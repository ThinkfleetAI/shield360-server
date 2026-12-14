import { readApplicationSecurity } from "@/lib/application-security/read";
import type { AppSecurityPart } from "@/lib/application-security/shared";
import { moduleJobGate } from "@/lib/modules/jobs";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { getEdgeSettings, listEdgeInstances } from "@/lib/platform/edge/store";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import prisma from "@/lib/prisma";
import { readEdgeInstances } from "@/lib/security/edge-instances/read";
import { raspConfigBody, raspConfigVersion } from "@/lib/security/rasp/config";
import { effectiveRaspSettings, getRaspDefaults } from "@/lib/security/rasp/defaults";
import { listLegacyCustomRules } from "@/lib/security/rasp/custom-rules-store";
import { inheritedDecoyPaths, settingsOfRow, withInheritedDecoys } from "@/lib/security/rasp/settings";
import { defaultRaspSettings } from "@/lib/security/rasp/types";
import { readEdgeAppActivity } from "@/lib/security/runtime-events/read";
// SHIELD: security rules engine — versions as the signed config carries them.
import { raspWithRules, ruleSetInForce } from "@/lib/security/rules/serve";
import { raspActivityQuery, type ProtectionPart } from "@/lib/security/protection/queries";
import { buildProtectionApps, protectionTotals, type ProtectionInputs, type ProtectionOverview, type RaspActivity, type RouteActivity, type UnenrolledEdge } from "@/lib/security/protection/shared";
import { consoleLog } from "@/utils/log";

// SHIELD: WAF & RASP — the page's one read: every app in the caller's current
// environment, from the same readers Application security uses, plus the last
// 24 hours of decisions and the evidence of what is in force (shared.ts says
// what that evidence can and cannot prove). A layer the role may not read is
// not read. A read that fails costs that part only, and says so.

const DAY_MS = 86_400_000;
const LIMIT = 1000;

/** A ClickHouse time we stored ("2026-10-29 12:00:00.123", UTC) as ISO 8601. */
const iso = (value: unknown): string | null => {
	const text = typeof value === "string" ? value : "";
	if (!text) return null;
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

async function readRaspActivity(tenantId: string, now: Date): Promise<RaspActivity[]> {
	const query = raspActivityQuery(tenantId, new Date(now.getTime() - DAY_MS));
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return ((data || []) as Record<string, unknown>[]).map((r) => ({
		app: String(r.app ?? ""),
		blocked: Number(r.blocked) || 0,
		monitored: Number(r.monitored) || 0,
		configVersion: String(r.config_version ?? ""),
		lastEvent: iso(r.last_event),
	}));
}

async function readRaspVersions(tenantId: string, names: string[]) {
	const [rows, managed, content, custom, inherited, envDefaults, ruleSet] = await Promise.all([
		prisma.raspSetting.findMany({ where: { databaseConfigId: tenantId }, orderBy: { app: "asc" }, take: LIMIT }),
		moduleJobGate("security").allowsConfig(tenantId),
		contentPolicyFor(tenantId),
		listLegacyCustomRules(tenantId),
		inheritedDecoyPaths(tenantId),
		getRaspDefaults(tenantId),
		ruleSetInForce(tenantId),
	]);
	// SHIELD: RASP environment defaults — each app as it is actually configured.
	const settings = new Map(rows.map((r) => [r.app, effectiveRaspSettings(settingsOfRow(r as Parameters<typeof settingsOfRow>[0]), envDefaults.defaults)]));
	const updatedAt = new Map(rows.map((r) => [r.app, r.updatedAt.toISOString()]));
	const versions = new Map<string, string>();
	for (const app of names) {
		const own = managed ? settings.get(app) ?? effectiveRaspSettings(defaultRaspSettings(app), envDefaults.defaults) : defaultRaspSettings(app);
		const storesContent = managed && own.snippets ? content.settings.storeContent === true : false;
		// SHIELD: security rules engine — merged as /api/rasp/config merges it.
		const merged = managed ? await raspWithRules(tenantId, own, custom.rules, ruleSet) : { settings: own, customRules: [] };
		// The same body /api/rasp/config signs, so its version is the one the SDK reports.
		versions.set(app, raspConfigVersion(app, raspConfigBody(withInheritedDecoys(merged.settings, managed ? inherited : []), { managed, storesContent }, merged.customRules)));
	}
	const fallback = managed ? effectiveRaspSettings(defaultRaspSettings(""), envDefaults.defaults) : undefined;
	const engineAt = ruleSet?.updatedAt ?? null;
	const rulesUpdatedAt = !custom.updatedAt ? engineAt : !engineAt ? custom.updatedAt : custom.updatedAt > engineAt ? custom.updatedAt : engineAt;
	return { settings, updatedAt, versions, rulesUpdatedAt, fallback };
}

async function readEdgeSide(tenantId: string, now: Date) {
	const window = { start: new Date(now.getTime() - DAY_MS), end: now };
	const [view, stored, fleet] = await Promise.all([
		getEdgeSettings(tenantId),
		prisma.edgeSettings.findUnique({ where: { databaseConfigId: tenantId }, select: { updatedAt: true } }),
		readEdgeInstances(tenantId, window).catch((err: unknown) => {
			consoleLog(`WAF & RASP: Edge fleet unavailable (${err instanceof Error ? err.name : "error"})`);
			return [];
		}),
	]);
	const instances = await listEdgeInstances(tenantId);
	const unenrolled: UnenrolledEdge[] = fleet.filter((i) => !i.enrolled && i.name).map((i) => ({ name: i.name, routes: i.routes, lastSeen: i.lastSeen }));
	return { settings: view.waf, updatedAt: stored?.updatedAt.toISOString() ?? null, instances, unenrolled };
}

export async function readProtection(scope: { databaseConfigId: string; can: Set<ProtectionPart> }, now = new Date()): Promise<ProtectionOverview> {
	const tenantId = scope.databaseConfigId;
	const unavailable = new Set<AppSecurityPart>();
	const part = async <T>(name: ProtectionPart, read: () => Promise<T>): Promise<T | null> => {
		if (!scope.can.has(name)) return null;
		try {
			return await read();
		} catch (err) {
			consoleLog(`WAF & RASP: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
			unavailable.add(name);
			return null;
		}
	};
	const base = await readApplicationSecurity({ databaseConfigId: tenantId, can: new Set<AppSecurityPart>(scope.can), canSeeAgents: false, canContain: false }, null, now);
	for (const name of base.unavailable) unavailable.add(name);

	let activityRead = true;
	const activity = async <T>(read: () => Promise<T[]>): Promise<T[]> => {
		try {
			return await read();
		} catch (err) {
			if (!isMissingTable(err)) {
				activityRead = false;
				consoleLog(`WAF & RASP: activity unavailable (${err instanceof Error ? err.name : "error"})`);
			}
			return [];
		}
	};
	const names = base.apps.map((a) => a.app);
	const [waf, rasp, routeActivity, raspActivity] = await Promise.all([
		part("waf", () => readEdgeSide(tenantId, now)),
		part("runtime", () => readRaspVersions(tenantId, names)),
		scope.can.has("waf") ? activity<RouteActivity>(() => readEdgeAppActivity(tenantId, { start: new Date(now.getTime() - DAY_MS), end: now })) : Promise.resolve([]),
		scope.can.has("runtime") ? activity<RaspActivity>(() => readRaspActivity(tenantId, now)) : Promise.resolve([]),
	]);
	const inputs: ProtectionInputs = { apps: base.apps, waf, rasp, routeActivity, raspActivity };
	const apps = buildProtectionApps(inputs);
	return {
		apps,
		totals: protectionTotals(apps),
		unenrolled: waf?.unenrolled ?? [],
		restricted: base.restricted,
		unavailable: Array.from(unavailable),
		activityRead,
		generatedAt: now.toISOString(),
	};
}
