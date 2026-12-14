import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import prisma from "@/lib/prisma";
import { hashSecret } from "@/lib/platform/collector/enrollment";
import { issuedKeyLabel } from "@/lib/platform/issued-key-label";

// SHIELD: keys for the hosted AI proxy (proxy.shield360.ai).
//
// A proxy key names one environment (a database config): the hosted proxy
// resolves it, through POST /api/internal/hosted-proxy/resolve, to that
// environment's AI policy, and every decision it reports is written into that
// environment's data, found again from the key on arrival. The key travels in
// the base URL apps use (https://proxy.shield360.ai/t/<key>/openai/v1), so it
// is a credential: 256 random bits, shown once, stored only as its SHA-256
// hash (as install keys and collector tokens are), revocable, optionally
// expiring. A revoked or expired key stops working within the proxy's cache
// TTL (KEY_TTL_SECONDS).
//
// The hosted proxy authenticates to the internal routes with a service secret
// (SHIELD360_HOSTED_PROXY_SECRET). Where it is not set — every self-hosted
// deployment — the internal routes do not exist and no key can be made.

export const PROXY_KEY_PREFIX = "s360p_";
/** How the hosted proxy proves itself to the internal routes. Not Authorization: middleware reads a Bearer header as an API key. */
export const HOSTED_PROXY_SECRET_HEADER = "x-shield360-hosted-proxy-secret";
export const HOSTED_PROXY_SECRET_ENV = "SHIELD360_HOSTED_PROXY_SECRET";
export const HOSTED_PROXY_URL_ENV = "SHIELD360_HOSTED_PROXY_URL";
export const HOSTED_PROXY_REGION_ENV = "SHIELD360_HOSTED_PROXY_REGION";
/** Keys per resolve call; the proxy batches up to this many. */
export const MAX_RESOLVE_KEYS = 100;
/** How long the proxy may keep a resolved key: revocation takes effect within this. */
export const KEY_TTL_SECONDS = 60;
/** Active keys one environment may hold. */
export const MAX_ACTIVE_PROXY_KEYS = 50;
export const MAX_PROXY_KEY_NAME = 128;
const MIN_SECRET_LENGTH = 32;
const LAST_USED_RESOLUTION_MS = 60_000;

const KEY_PATTERN = /^s360p_[A-Za-z0-9_-]{32,128}$/;

export function isProxyKeyShaped(value: unknown): value is string {
	return typeof value === "string" && KEY_PATTERN.test(value);
}

/** The service secret, or null when this deployment runs no hosted proxy. */
export function hostedProxySecret(): string | null {
	const secret = process.env[HOSTED_PROXY_SECRET_ENV]?.trim() || "";
	return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

export type HostedProxyInfo = { url: string; region: string | null };

/**
 * Where the hosted proxy is, for the panel: its public URL and region. Null
 * unless both the URL and the service secret are configured, so a deployment
 * that has not set the proxy up never offers it.
 */
export function hostedProxyInfo(): HostedProxyInfo | null {
	if (!hostedProxySecret()) return null;
	const raw = process.env[HOSTED_PROXY_URL_ENV]?.trim() || "";
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
	const region = process.env[HOSTED_PROXY_REGION_ENV]?.trim().slice(0, 80) || null;
	return { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}`, region };
}

/**
 * Whether a request carries the service secret. Both sides are hashed first,
 * so the comparison is constant-time and says nothing about the length.
 */
export function hasHostedProxySecret(request: Request, secret: string): boolean {
	const presented = request.headers.get(HOSTED_PROXY_SECRET_HEADER) || "";
	if (!presented) return false;
	const a = createHash("sha256").update(presented).digest();
	const b = createHash("sha256").update(secret).digest();
	return timingSafeEqual(a, b);
}

/**
 * The opaque tenant id the proxy keys its limits by: a keyed hash of the
 * environment, so the proxy never holds a database config id it could use
 * anywhere else. Every key of one environment shares it.
 */
export function hostedTenantId(databaseConfigId: string, secret: string): string {
	return `t_${createHmac("sha256", secret).update(`hosted-proxy-tenant:${databaseConfigId}`).digest("hex").slice(0, 32)}`;
}

export type ProxyKeySummary = {
	id: string;
	name: string;
	prefix: string;
	createdBy: string;
	createdAt: Date;
	lastUsedAt: Date | null;
	expiresAt: Date | null;
	revokedAt: Date | null;
};

const SUMMARY_SELECT = {
	id: true,
	name: true,
	prefix: true,
	createdBy: true,
	createdAt: true,
	lastUsedAt: true,
	expiresAt: true,
	revokedAt: true,
} as const;

/** SHIELD: a key is shown by its type marker and record id, never its own characters (keys made before kept some). */
const labelled = <T extends { id: string; prefix: string }>(row: T): T => ({ ...row, prefix: issuedKeyLabel(PROXY_KEY_PREFIX, row.id) });

export async function listProxyKeys(databaseConfigId: string): Promise<ProxyKeySummary[]> {
	const rows = await prisma.proxyKey.findMany({
		where: { databaseConfigId },
		select: SUMMARY_SELECT,
		orderBy: [{ revokedAt: "asc" }, { createdAt: "desc" }],
	});
	return rows.map(labelled);
}

export async function countActiveProxyKeys(databaseConfigId: string, now = new Date()): Promise<number> {
	return prisma.proxyKey.count({
		where: { databaseConfigId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
	});
}

/** Makes a key. The key itself is returned once and never stored. */
export async function createProxyKey(input: {
	databaseConfigId: string;
	userId: string;
	name: string;
	expiresAt?: Date | null;
}): Promise<{ proxyKey: string; key: ProxyKeySummary }> {
	const proxyKey = `${PROXY_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
	const key = await prisma.proxyKey.create({
		data: {
			databaseConfigId: input.databaseConfigId,
			name: input.name.slice(0, MAX_PROXY_KEY_NAME),
			keyHash: hashSecret(proxyKey),
			// The public type marker only: no character of the key is stored.
			prefix: PROXY_KEY_PREFIX,
			createdBy: input.userId,
			expiresAt: input.expiresAt ?? null,
		},
		select: SUMMARY_SELECT,
	});
	return { proxyKey, key: labelled(key) };
}

/** Revokes a key of this environment. */
export async function revokeProxyKey(databaseConfigId: string, id: string): Promise<boolean> {
	const result = await prisma.proxyKey.updateMany({
		where: { id, databaseConfigId, revokedAt: null },
		data: { revokedAt: new Date() },
	});
	return result.count > 0;
}

export type ActiveProxyKey = { id: string; databaseConfigId: string; expiresAt: Date | null };

/**
 * The keys among these that are usable now (known, not revoked, not expired),
 * by the key as given. Anything not shaped like a key is never looked up.
 */
export async function findActiveProxyKeys(keys: string[], now = new Date()): Promise<Map<string, ActiveProxyKey>> {
	const found = new Map<string, ActiveProxyKey>();
	for (const [key, { active, ...row }] of Array.from((await findReportingProxyKeys(keys, now)).entries())) {
		if (active) found.set(key, row);
	}
	return found;
}

/**
 * How long after a key is revoked or expires its decisions are still taken:
 * the proxy may have served it for up to a minute (its cache TTL), or ten
 * (its stale grace while the platform was unreachable), and delivers what it
 * decided a few seconds later. The decisions were made under the key while it
 * was in force, so they are evidence and are kept.
 */
export const EVENT_GRACE_MS = 15 * 60 * 1000;

export type ReportingProxyKey = ActiveProxyKey & { active: boolean };

/**
 * The keys among these whose decisions may be written now: active ones, and
 * ones revoked or expired within EVENT_GRACE_MS (active: false, so the caller
 * can tell the proxy to forget them).
 */
export async function findReportingProxyKeys(keys: string[], now = new Date()): Promise<Map<string, ReportingProxyKey>> {
	const byHash = new Map<string, string[]>();
	for (const key of keys) {
		if (!isProxyKeyShaped(key)) continue;
		const hash = hashSecret(key);
		byHash.set(hash, [...(byHash.get(hash) || []), key]);
	}
	const found = new Map<string, ReportingProxyKey>();
	if (byHash.size === 0) return found;
	const rows = await prisma.proxyKey.findMany({
		where: { keyHash: { in: Array.from(byHash.keys()) } },
		select: { id: true, databaseConfigId: true, keyHash: true, expiresAt: true, revokedAt: true },
	});
	const cutoff = now.getTime() - EVENT_GRACE_MS;
	for (const row of rows) {
		const ended = Math.min(row.revokedAt?.getTime() ?? Infinity, row.expiresAt?.getTime() ?? Infinity);
		const active = ended > now.getTime();
		if (!active && ended < cutoff) continue;
		for (const key of byHash.get(row.keyHash) || []) {
			found.set(key, { id: row.id, databaseConfigId: row.databaseConfigId, expiresAt: row.expiresAt, active });
		}
	}
	return found;
}

/** Records use, at most once a minute per key. Never throws. */
export async function touchProxyKeys(ids: string[], now = new Date()): Promise<void> {
	if (ids.length === 0) return;
	await prisma.proxyKey
		.updateMany({
			where: {
				id: { in: ids },
				OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - LAST_USED_RESOLUTION_MS) } }],
			},
			data: { lastUsedAt: now },
		})
		.catch(() => undefined);
}

/** How long the proxy may keep a key: KEY_TTL_SECONDS, or less when it expires sooner. */
export function ttlFor(key: ActiveProxyKey, now = new Date()): number {
	if (!key.expiresAt) return KEY_TTL_SECONDS;
	const left = Math.floor((key.expiresAt.getTime() - now.getTime()) / 1000);
	return Math.max(1, Math.min(KEY_TTL_SECONDS, left));
}
