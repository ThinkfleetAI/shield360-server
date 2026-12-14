import { randomBytes, timingSafeEqual } from "crypto";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
// SHIELD: app identity — the app name a route reports, checked like every app name.
import { appNameOf } from "@/lib/security/app-identity";
import { noteProtectedApps, protectedEdgeRoutes } from "@/lib/billing/protected-apps";
import { parseEdgeWaf, readStoredEdgeWaf, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { hashSecret, newCollectorToken } from "@/lib/platform/collector/enrollment";
import { issuedKeyLabel } from "@/lib/platform/issued-key-label";
import { PROXY_STALE_AFTER_MS, type ProxyStatus } from "@/lib/platform/collector/proxy-setup";
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";
// SHIELD: Edge firewall — the listeners an instance reports.
import { parseReportedFirewall, type ReportedFirewall } from "@/lib/platform/edge/firewall";
// SHIELD: Edge network firewall — rule ids in force, hits and issues an instance reports.
import { parseReportedNetworkFirewall, type ReportedNetworkFirewall } from "@/lib/platform/edge/network-firewall";
// SHIELD: dynamic honeypots — what an instance reports.
import { parseReportedHoneypots, type ReportedHoneypots } from "@/lib/platform/edge/honeypots";
// SHIELD: marketplace metering — a marketplace install's instance-hours and bytes.
import { parseEdgeMetering, recordEdgeMeteringBeat, type EdgeMetering } from "@/lib/platform/edge/marketplace-metering";

// SHIELD: Shield360 Edge enrollment (cli/internal/edge, deploy/edge/README.md).
//
// An admin makes an Edge enrollment token for the current environment. An Edge
// instance exchanges it once (POST /api/edge/enroll) for its own collector
// token, kind "edge", and keeps that on disk owner-only. With it the instance
// reads the AI policy (GET /api/collector/device/policy, the AI proxy's
// endpoint), reports AI decisions and usage to the collector ingest route,
// and sends a heartbeat (POST /api/edge/heartbeat) that this file records.
//
// Only SHA-256 hashes of either secret are stored. Revoking the instance's
// collector device revokes the instance; revoking a token stops new
// enrollments only.

export const EDGE_TOKEN_PREFIX = "s360e_";
export const MAX_EDGE_NAME = 128;
export const MAX_EDGE_ROUTES = 64;
export const MAX_ACTIVE_EDGE_TOKENS = 25;

const MAX_FIELD = 128;
const ROUTE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const VENDOR = /^[a-z0-9][a-z0-9_.-]{0,31}$/;
export const EDGE_HEALTH = ["ok", "degraded", "unknown"] as const;
export type EdgeHealth = (typeof EDGE_HEALTH)[number];
export const EDGE_BUDGET_PERIODS = ["hour", "day", "month"] as const;
export type EdgeBudgetPeriod = (typeof EDGE_BUDGET_PERIODS)[number];
const COUNTER_KEYS = ["requests", "blocked", "aiRequests", "aiBlocked", "budgetBlocked"] as const;

const clean = (value: unknown, max = MAX_FIELD) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const isObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

// ── Enrollment tokens ────────────────────────────────────────────────

export type EdgeTokenSummary = {
	id: string;
	name: string;
	label: string;
	createdAt: Date;
	expiresAt: Date | null;
	revokedAt: Date | null;
	lastUsedAt: Date | null;
	enrollCount: number;
};

const TOKEN_SELECT = {
	id: true,
	name: true,
	createdAt: true,
	expiresAt: true,
	revokedAt: true,
	lastUsedAt: true,
	enrollCount: true,
} as const;

type TokenRow = Omit<EdgeTokenSummary, "label">;
const labelled = (row: TokenRow): EdgeTokenSummary => ({ ...row, label: issuedKeyLabel(EDGE_TOKEN_PREFIX, row.id) });

export const newEdgeToken = () => `${EDGE_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;

/** Makes a token. The token itself is returned once and never stored. */
export async function createEdgeToken(input: {
	databaseConfigId: string;
	userId: string;
	name: string;
	expiresAt?: Date | null;
}): Promise<{ token: string; summary: EdgeTokenSummary }> {
	const token = newEdgeToken();
	const row = await prisma.edgeEnrollmentToken.create({
		data: {
			databaseConfigId: input.databaseConfigId,
			name: input.name.slice(0, MAX_EDGE_NAME),
			tokenHash: hashSecret(token),
			createdByUserId: input.userId,
			expiresAt: input.expiresAt ?? null,
		},
		select: TOKEN_SELECT,
	});
	return { token, summary: labelled(row) };
}

export async function listEdgeTokens(databaseConfigId: string): Promise<EdgeTokenSummary[]> {
	const rows = await prisma.edgeEnrollmentToken.findMany({
		where: { databaseConfigId },
		select: TOKEN_SELECT,
		orderBy: { createdAt: "desc" },
	});
	return rows.map(labelled);
}

export async function countActiveEdgeTokens(databaseConfigId: string): Promise<number> {
	return prisma.edgeEnrollmentToken.count({ where: { databaseConfigId, revokedAt: null } });
}

/** Revokes a token in this environment only. Instances already enrolled keep working. */
export async function revokeEdgeToken(databaseConfigId: string, id: string): Promise<boolean> {
	const result = await prisma.edgeEnrollmentToken.updateMany({
		where: { id, databaseConfigId, revokedAt: null },
		data: { revokedAt: new Date() },
	});
	return result.count > 0;
}

// ── Enroll ───────────────────────────────────────────────────────────

export type EdgeEnrollInput = { token: string; name: string; hostname: string; version: string };

export function parseEdgeEnrollInput(body: unknown): EdgeEnrollInput | null {
	if (!isObject(body)) return null;
	const token = clean(body.token, 256);
	const name = clean(body.name, MAX_EDGE_NAME);
	if (!token.startsWith(EDGE_TOKEN_PREFIX) || token.length < EDGE_TOKEN_PREFIX.length + 32 || !name) return null;
	if (body.version !== undefined && typeof body.version !== "string") return null;
	if (body.hostname !== undefined && typeof body.hostname !== "string") return null;
	return { token, name, hostname: clean(body.hostname), version: clean(body.version, 64) };
}

export type EdgeEnrollResult =
	| { ok: true; instanceId: string; collectorId: string; token: string; databaseConfigId: string; tokenId: string }
	| { ok: false; reason: "invalid" }
	| { ok: false; reason: "revoked" | "expired"; databaseConfigId: string; tokenId: string };

/** Equal hashes, compared in constant time. */
function sameHash(a: string, b: string): boolean {
	const x = Buffer.from(a, "hex");
	const y = Buffer.from(b, "hex");
	return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** Exchanges an enrollment token for a new instance and its collector token. */
/** SHIELD: an earlier instance of the same name and token, silent this long, is revoked when one enrolls. */
export const EDGE_REENROLL_SILENT_MS = 10 * 60 * 1000;

export async function enrollEdge(input: EdgeEnrollInput): Promise<EdgeEnrollResult> {
	const hash = hashSecret(input.token);
	const key = await prisma.edgeEnrollmentToken.findUnique({ where: { tokenHash: hash } });
	if (!key || !sameHash(key.tokenHash, hash)) return { ok: false, reason: "invalid" };
	const scope = { databaseConfigId: key.databaseConfigId, tokenId: key.id };
	if (key.revokedAt) return { ok: false, reason: "revoked", ...scope };
	if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) return { ok: false, reason: "expired", ...scope };
	// A closing organisation enrolls nothing new.
	const { isDatabaseConfigReadOnly } = await import("@/lib/offboarding/lifecycle");
	if (await isDatabaseConfigReadOnly(key.databaseConfigId)) return { ok: false, reason: "revoked", ...scope };

	const token = newCollectorToken();
	const now = new Date();
	const result = await prisma.$transaction(async (tx) => {
		// SHIELD: no instance pile-up — a pod that restarts enrolls again under
		// the same name with the same token; the earlier instances of that name
		// and token that have been silent for over ten minutes are revoked here.
		const silentSince = new Date(now.getTime() - EDGE_REENROLL_SILENT_MS);
		const stale = await tx.edgeInstance.findMany({
			where: {
				databaseConfigId: key.databaseConfigId,
				enrollmentTokenId: key.id,
				name: input.name,
				OR: [{ lastHeartbeatAt: { lt: silentSince } }, { lastHeartbeatAt: null, enrolledAt: { lt: silentSince } }],
			},
			select: { deviceId: true },
			take: MAX_EDGE_CLEAR_BATCH,
		});
		if (stale.length) {
			await tx.collectorDevice.updateMany({
				where: { id: { in: stale.map((s) => s.deviceId) }, databaseConfigId: key.databaseConfigId, kind: "edge", revokedAt: null },
				data: { revokedAt: now },
			});
		}
		const device = await tx.collectorDevice.create({
			data: {
				databaseConfigId: key.databaseConfigId,
				tokenHash: hashSecret(token),
				hostname: `edge:${input.name}`,
				// An instance serves many people: it is nobody's device.
				username: "",
				collectorVersion: input.version,
				kind: "edge",
				lastSeenAt: now,
			},
			select: { id: true },
		});
		const instance = await tx.edgeInstance.create({
			data: {
				databaseConfigId: key.databaseConfigId,
				deviceId: device.id,
				enrollmentTokenId: key.id,
				name: input.name,
				version: input.version,
			},
			select: { id: true },
		});
		await tx.edgeEnrollmentToken.update({
			where: { id: key.id },
			data: { lastUsedAt: now, enrollCount: { increment: 1 } },
		});
		return { deviceId: device.id, instanceId: instance.id };
	});
	return { ok: true, instanceId: result.instanceId, collectorId: result.deviceId, token, ...scope };
}

// ── Heartbeat ────────────────────────────────────────────────────────

/** SHIELD: AI app prompt checks — the mode Edge reports in force on a route (Edge 1.0.11+); absent from older Edge. */
export const EDGE_AI_APP_MODES = ["monitor", "block", "off"] as const;
export type EdgeAiAppMode = (typeof EDGE_AI_APP_MODES)[number];
const isAiAppMode = (v: unknown): v is EdgeAiAppMode => typeof v === "string" && (EDGE_AI_APP_MODES as readonly string[]).includes(v);
/**
 * SHIELD: app identity — `app` is the Shield360 app name the route's events
 * carry and `upstreamHost` its upstream's host name (app routes only;
 * absent from older Edge), which lib/security/app-aliases.ts maps to the service behind it.
 */
export type EdgeRoute = { name: string; ai: boolean; vendor?: string; aiApp?: EdgeAiAppMode; app?: string; upstreamHost?: string };
/** A host name as Edge reports an upstream's: letters, digits, dots and dashes. */
const UPSTREAM_HOST = /^[a-z0-9]([a-z0-9-]{0,62})(\.[a-z0-9]([a-z0-9-]{0,62}))*$/;
export type EdgeCounters = Partial<Record<(typeof COUNTER_KEYS)[number], number>>;
export type EdgeHeartbeat = {
	version: string;
	health: EdgeHealth;
	policyVersion: string;
	routes: EdgeRoute[];
	counters: EdgeCounters;
	/** SHIELD: identity-aware access — the build (Edge 1.1+); absent from older Edge. */
	edition?: "community" | "commercial";
	/** SHIELD: what the instance enforces (auth_proxy); absent from older Edge, which enforce none of them. */
	capabilities?: string[];
	/** SHIELD: Edge firewall — listeners and issues; null: the instance has no firewall configured. */
	firewall?: ReportedFirewall | null;
	/** SHIELD: Edge network firewall — null: not enabled on the instance. */
	networkFirewall?: ReportedNetworkFirewall | null;
	/** SHIELD: dynamic honeypots — null: off on the instance. */
	honeypots?: ReportedHoneypots | null;
	/** SHIELD: marketplace metering — null: not a marketplace install. */
	metering?: EdgeMetering | null;
};

const CAPABILITY = /^[a-z0-9][a-z0-9_.]{0,31}$/;

/** A heartbeat body, or null when anything in it is not what Edge sends. */
export function parseEdgeHeartbeat(body: unknown): EdgeHeartbeat | null {
	if (!isObject(body)) return null;
	if (typeof body.version !== "string" || body.version.length > 64) return null;
	const health = body.health === undefined ? "unknown" : body.health;
	if (typeof health !== "string" || !(EDGE_HEALTH as readonly string[]).includes(health)) return null;
	if (body.policyVersion !== undefined && typeof body.policyVersion !== "string") return null;
	if (!Array.isArray(body.routes) || body.routes.length > MAX_EDGE_ROUTES) return null;
	const routes: EdgeRoute[] = [];
	for (const r of body.routes) {
		if (!isObject(r) || typeof r.name !== "string" || !ROUTE_NAME.test(r.name)) return null;
		if (r.ai !== undefined && typeof r.ai !== "boolean") return null;
		if (r.vendor !== undefined && (typeof r.vendor !== "string" || !VENDOR.test(r.vendor))) return null;
		if (r.aiApp !== undefined && !isAiAppMode(r.aiApp)) return null;
		// SHIELD: app identity — optional and only informative: a value that is not well formed is dropped, never the heartbeat.
		const app = appNameOf(r.app);
		const upstreamHost = typeof r.upstreamHost === "string" && r.upstreamHost.length <= 253 && UPSTREAM_HOST.test(r.upstreamHost) ? r.upstreamHost : "";
		routes.push({
			name: r.name,
			ai: r.ai === true,
			...(r.vendor ? { vendor: r.vendor as string } : {}),
			...(r.aiApp ? { aiApp: r.aiApp } : {}),
			...(app ? { app } : {}),
			...(upstreamHost ? { upstreamHost } : {}),
		});
	}
	const counters: EdgeCounters = {};
	if (body.counters !== undefined) {
		if (!isObject(body.counters)) return null;
		for (const k of COUNTER_KEYS) {
			const v = body.counters[k];
			if (v === undefined) continue;
			if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) return null;
			counters[k] = v;
		}
	}
	if (body.edition !== undefined && body.edition !== "community" && body.edition !== "commercial") return null;
	if (body.capabilities !== undefined && body.capabilities !== null && (!Array.isArray(body.capabilities) || body.capabilities.length > 16 || !body.capabilities.every((c) => typeof c === "string" && CAPABILITY.test(c)))) return null;
	const capabilities = Array.isArray(body.capabilities) ? Array.from(new Set(body.capabilities as string[])) : undefined;
	// SHIELD: Edge firewall — a section that is not what Edge sends is dropped, never the whole heartbeat.
	const firewall = body.firewall === undefined || body.firewall === null ? null : parseReportedFirewall(body.firewall);
	// SHIELD: Edge network firewall — likewise dropped alone when malformed.
	const networkFirewall = body.networkFirewall === undefined || body.networkFirewall === null ? null : parseReportedNetworkFirewall(body.networkFirewall);
	// SHIELD: dynamic honeypots — likewise dropped alone when malformed.
	const honeypots = body.honeypots === undefined || body.honeypots === null ? null : parseReportedHoneypots(body.honeypots);
	// SHIELD: marketplace metering — dropped alone when malformed (nothing is metered then).
	const metering = body.metering === undefined || body.metering === null ? null : parseEdgeMetering(body.metering);
	return {
		firewall,
		metering,
		networkFirewall,
		honeypots,
		version: body.version.trim(),
		health: health as EdgeHealth,
		policyVersion: clean(body.policyVersion, 64),
		routes,
		counters,
		...(body.edition ? { edition: body.edition } : {}),
		...(capabilities ? { capabilities } : {}),
	};
}

/** Records a heartbeat for the instance holding this device, in its own environment only. */
export async function recordEdgeHeartbeat(device: { id: string; databaseConfigId: string }, beat: EdgeHeartbeat): Promise<boolean> {
	const now = new Date();
	const result = await prisma.edgeInstance.updateMany({
		where: { deviceId: device.id, databaseConfigId: device.databaseConfigId },
		data: {
			version: beat.version,
			health: beat.health,
			policyVersion: beat.policyVersion,
			routes: beat.routes,
			counters: beat.counters,
			...(beat.edition ? { edition: beat.edition } : {}),
			// An Edge that does not report capabilities enforces none of them.
			capabilities: beat.capabilities ?? [],
			// SHIELD: Edge firewall — what the instance reports now (null: none configured).
			firewall: beat.firewall ? (beat.firewall as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
			// SHIELD: Edge network firewall — what the instance reports now (null: not enabled).
			networkFirewall: beat.networkFirewall ? (beat.networkFirewall as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
			// SHIELD: dynamic honeypots — what the instance reports now (null: off).
			honeypots: beat.honeypots ? (beat.honeypots as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
			lastHeartbeatAt: now,
		},
	});
	// SHIELD: four-pillar billing — the apps behind this instance's routes count as protected this month (hosted only).
	if (result.count > 0) noteProtectedApps(device.databaseConfigId, protectedEdgeRoutes(beat.routes), "edge");
	// SHIELD: marketplace metering — this hour counts for a marketplace install (hosted only).
	if (result.count > 0) await recordEdgeMeteringBeat({ databaseConfigId: device.databaseConfigId, instanceId: device.id }, beat.metering ?? null, now);
	if (result.count > 0 && beat.version) {
		await prisma.collectorDevice
			.updateMany({ where: { id: device.id, databaseConfigId: device.databaseConfigId }, data: { collectorVersion: beat.version } })
			.catch(() => undefined);
	}
	return result.count > 0;
}

// ── List ─────────────────────────────────────────────────────────────

export type EdgeInstanceRow = {
	id: string;
	deviceId: string;
	name: string;
	version: string;
	health: string;
	policyVersion: string;
	routes: EdgeRoute[];
	counters: EdgeCounters;
	enrolledAt: string;
	lastSeenAt: string | null;
	revokedAt: string | null;
	status: ProxyStatus;
	/** SHIELD: identity-aware access — community | commercial; "" before the instance reported it. */
	edition?: string;
	/** SHIELD: what the instance enforces (auth_proxy); empty for Edge before 1.1. */
	capabilities?: string[];
	/** SHIELD: Edge firewall — listeners and issues from the last heartbeat; null: none configured. */
	firewall?: ReportedFirewall | null;
	/** SHIELD: Edge network firewall — from the last heartbeat; null: not enabled. */
	networkFirewall?: ReportedNetworkFirewall | null;
	/** SHIELD: dynamic honeypots — from the last heartbeat; null: off. */
	honeypots?: ReportedHoneypots | null;
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

const routesOf = (value: unknown): EdgeRoute[] =>
	Array.isArray(value)
		? value.filter(isObject).map((r) => ({ name: String(r.name ?? ""), ai: r.ai === true, ...(typeof r.vendor === "string" ? { vendor: r.vendor } : {}), ...(isAiAppMode(r.aiApp) ? { aiApp: r.aiApp } : {}) }))
		: [];

const countersOf = (value: unknown): EdgeCounters => {
	if (!isObject(value)) return {};
	const out: EdgeCounters = {};
	for (const k of COUNTER_KEYS) if (typeof value[k] === "number") out[k] = value[k] as number;
	return out;
};

/** active within five minutes of its last heartbeat, stale after, never before one, revoked with its token (as proxies). */
export function edgeStatus(lastSeenAt: string | null, revokedAt: string | null, now = Date.now()): ProxyStatus {
	if (revokedAt) return "revoked";
	if (!lastSeenAt) return "never";
	return now - new Date(lastSeenAt).getTime() <= PROXY_STALE_AFTER_MS ? "active" : "stale";
}

const STATUS_ORDER: Record<ProxyStatus, number> = { active: 0, stale: 1, never: 2, revoked: 3 };

/** The environment's Edge instances: active first, revoked last. */
export async function listEdgeInstances(databaseConfigId: string, now = Date.now()): Promise<EdgeInstanceRow[]> {
	const rows = await prisma.edgeInstance.findMany({ where: { databaseConfigId }, orderBy: { enrolledAt: "desc" }, take: 500 });
	const devices = rows.length
		? await prisma.collectorDevice.findMany({
				where: { databaseConfigId, id: { in: rows.map((r) => r.deviceId) } },
				select: { id: true, revokedAt: true },
			})
		: [];
	const revoked = new Map(devices.map((d) => [d.id, d.revokedAt]));
	return rows
		.map((r) => {
			// A device that is gone (deleted with its environment) is as good as revoked.
			const revokedAt = revoked.has(r.deviceId) ? iso(revoked.get(r.deviceId)) : iso(r.enrolledAt);
			const lastSeenAt = iso(r.lastHeartbeatAt);
			return {
				id: r.id,
				deviceId: r.deviceId,
				name: r.name,
				version: r.version,
				health: r.health,
				policyVersion: r.policyVersion,
				routes: routesOf(r.routes),
				counters: countersOf(r.counters),
				enrolledAt: r.enrolledAt.toISOString(),
				lastSeenAt,
				revokedAt,
				status: edgeStatus(lastSeenAt, revokedAt, now),
				edition: r.edition ?? "",
				capabilities: Array.isArray(r.capabilities) ? r.capabilities : [],
				firewall: r.firewall ? parseReportedFirewall(r.firewall) : null,
				networkFirewall: r.networkFirewall ? parseReportedNetworkFirewall(r.networkFirewall) : null,
				honeypots: r.honeypots ? parseReportedHoneypots(r.honeypots) : null,
			};
		})
		.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? ""));
}

/** Revokes an instance's collector token, in this environment only. */
export async function revokeEdgeInstance(databaseConfigId: string, id: string): Promise<boolean> {
	const instance = await prisma.edgeInstance.findFirst({ where: { id, databaseConfigId }, select: { deviceId: true } });
	if (!instance) return false;
	const result = await prisma.collectorDevice.updateMany({
		where: { id: instance.deviceId, databaseConfigId, revokedAt: null },
		data: { revokedAt: new Date() },
	});
	return result.count > 0;
}

/** SHIELD: Edge instances page — "Clear old instances" accepts a silence of 24 hours to a year. */
export const MIN_EDGE_CLEAR_HOURS = 24;
export const MAX_EDGE_CLEAR_HOURS = 24 * 365;
const MAX_EDGE_CLEAR_BATCH = 5000;

/**
 * SHIELD: Edge instances page — revokes, in this environment only, the
 * instances not revoked yet whose last heartbeat (or enrollment, when they
 * never sent one) is older than `olderThanHours`. Instances seen within the
 * window, including every active one, are untouched. Returns how many were revoked.
 */
export async function revokeOldEdgeInstances(databaseConfigId: string, olderThanHours: number, now = Date.now()): Promise<number> {
	const cutoff = new Date(now - olderThanHours * 60 * 60 * 1000);
	const rows = await prisma.edgeInstance.findMany({
		where: { databaseConfigId, OR: [{ lastHeartbeatAt: { lt: cutoff } }, { lastHeartbeatAt: null, enrolledAt: { lt: cutoff } }] },
		select: { deviceId: true, lastHeartbeatAt: true, enrolledAt: true, databaseConfigId: true },
		take: MAX_EDGE_CLEAR_BATCH,
	});
	// Checked again here, so nothing seen within the window is ever revoked.
	const deviceIds = rows
		.filter((r) => r.databaseConfigId === databaseConfigId && ((r.lastHeartbeatAt ?? r.enrolledAt) as Date).getTime() < cutoff.getTime())
		.map((r) => r.deviceId);
	if (!deviceIds.length) return 0;
	const result = await prisma.collectorDevice.updateMany({
		where: { id: { in: deviceIds }, databaseConfigId, kind: "edge", revokedAt: null },
		data: { revokedAt: new Date(now) },
	});
	return result.count;
}

// ── Settings (the per-key budget and the WAF) ────────────────────────

export type EdgeBudget = { limitUsd: number; period: EdgeBudgetPeriod; key: string };
/** SHIELD: virtual patching — a pack the console can offer (no rule text). */
export type EdgeRulePackSummary = { id: string; cve: string; title?: string; description?: string };
/** `packs`: the effective pack catalog (bundled + CVE protection feed), added by GET/PUT /api/edge/settings. */
export type EdgeSettingsView = { budget: EdgeBudget | null; waf: EdgeWafSettings; packs?: EdgeRulePackSummary[] };
/** A settings change: what is present is replaced, the rest kept. */
export type EdgeSettingsPatch = { budget?: EdgeBudget | null; waf?: EdgeWafSettings };

export const MAX_EDGE_BUDGET_USD = 1_000_000;
const BUDGET_KEY = /^(user|ip|header:[A-Za-z0-9-]{1,64})$/;

/**
 * A settings body, or null when malformed. It holds budget, waf or both;
 * `budget: null` turns the platform budget off.
 */
export function parseEdgeSettings(body: unknown): EdgeSettingsPatch | null {
	if (!isObject(body) || (!("budget" in body) && !("waf" in body))) return null;
	const patch: EdgeSettingsPatch = {};
	if ("waf" in body) {
		const waf = parseEdgeWaf(body.waf);
		if (!waf) return null;
		patch.waf = waf;
	}
	if (!("budget" in body)) return patch;
	const budget = parseBudget(body.budget);
	if (budget === undefined) return null;
	patch.budget = budget;
	return patch;
}

function parseBudget(b: unknown): EdgeBudget | null | undefined {
	if (b === null) return null;
	if (!isObject(b)) return undefined;
	const limit = b.limitUsd;
	if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0 || limit > MAX_EDGE_BUDGET_USD) return undefined;
	const period = b.period === undefined ? "day" : b.period;
	if (typeof period !== "string" || !(EDGE_BUDGET_PERIODS as readonly string[]).includes(period)) return undefined;
	const key = b.key === undefined ? "header:authorization" : b.key;
	if (typeof key !== "string" || !BUDGET_KEY.test(key)) return undefined;
	return { limitUsd: limit, period: period as EdgeBudgetPeriod, key: key.toLowerCase() };
}

export async function getEdgeSettings(databaseConfigId: string): Promise<EdgeSettingsView> {
	const row = await prisma.edgeSettings.findUnique({ where: { databaseConfigId } });
	const waf = readStoredEdgeWaf(row?.waf ?? null);
	if (!row || row.budgetLimitUsd === null || row.budgetLimitUsd <= 0) return { budget: null, waf };
	const period = (EDGE_BUDGET_PERIODS as readonly string[]).includes(row.budgetPeriod) ? (row.budgetPeriod as EdgeBudgetPeriod) : "day";
	const key = BUDGET_KEY.test(row.budgetKey) ? row.budgetKey : "header:authorization";
	return { budget: { limitUsd: row.budgetLimitUsd, period, key }, waf };
}

// SHIELD: per-route request limits — userId null: virtual patching's automatic protection and retire.
export async function saveEdgeSettings(databaseConfigId: string, userId: string | null, patch: EdgeSettingsPatch): Promise<EdgeSettingsView> {
	const data: Prisma.EdgeSettingsUncheckedUpdateInput = { updatedByUserId: userId };
	if (patch.budget !== undefined) {
		data.budgetLimitUsd = patch.budget?.limitUsd ?? null;
		data.budgetPeriod = patch.budget?.period ?? "day";
		data.budgetKey = patch.budget?.key ?? "header:authorization";
	}
	if (patch.waf !== undefined) data.waf = patch.waf as unknown as Prisma.InputJsonValue;
	await prisma.edgeSettings.upsert({
		where: { databaseConfigId },
		create: { ...(data as Omit<Prisma.EdgeSettingsUncheckedCreateInput, "databaseConfigId">), databaseConfigId },
		update: data,
	});
	// SHIELD: fast delivery — access lists people change reach Edge with the next check.
	if (patch.waf !== undefined) invalidateDelivery(databaseConfigId);
	return getEdgeSettings(databaseConfigId);
}

/** SHIELD: honeypot controls — whether the Edge instance on this collector device reported a capability. */
export async function edgeInstanceReads(deviceId: string, capability: string): Promise<boolean> {
	const row = await prisma.edgeInstance.findUnique({ where: { deviceId }, select: { capabilities: true } });
	return !!row && Array.isArray(row.capabilities) && row.capabilities.includes(capability);
}
