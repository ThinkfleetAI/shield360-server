import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { newBrowserKey } from "./keys";
import { normaliseOrigin } from "./origins";
import { BROWSER_LIMITS, type BrowserKeyRow } from "./shared";

// SHIELD: browser monitoring (RUM) — the browser keys of one environment.
// Always within the caller's current database config, never an id from the
// request: another environment's key is "not found".

export type BrowserKeyScope = { databaseConfigId: string; userId?: string };
export type KeyInputError = "name" | "origins" | "queryParams" | "shape";
export type KeyInput = { name: string; origins: string[]; queryParams: string[] };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const PARAM = /^[A-Za-z0-9_.\-[\]]{1,64}$/;

const SELECT = { id: true, name: true, publicKey: true, origins: true, queryParams: true, createdAt: true, revokedAt: true, lastUsedAt: true } as const;
type Row = Prisma.BrowserKeyGetPayload<{ select: typeof SELECT }>;

const toRow = (row: Row): BrowserKeyRow => ({
	id: row.id,
	name: row.name,
	publicKey: row.publicKey,
	origins: row.origins,
	queryParams: row.queryParams,
	createdAt: row.createdAt.toISOString(),
	revokedAt: row.revokedAt?.toISOString() ?? null,
	lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});

/** A whole key's settings from a request body, or what is wrong with them. */
export function parseKeyInput(body: unknown): KeyInput | { error: KeyInputError } {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "shape" };
	const b = body as Record<string, unknown>;
	const name = typeof b.name === "string" ? b.name.trim() : "";
	if (!name || name.length > BROWSER_LIMITS.name || CONTROL.test(name)) return { error: "name" };
	if (!Array.isArray(b.origins) || !b.origins.length || b.origins.length > BROWSER_LIMITS.origins) return { error: "origins" };
	const origins = b.origins.map(normaliseOrigin);
	if (origins.some((o) => !o)) return { error: "origins" };
	const rawParams = b.queryParams === undefined ? [] : b.queryParams;
	if (!Array.isArray(rawParams) || rawParams.length > BROWSER_LIMITS.queryParams) return { error: "queryParams" };
	const queryParams = rawParams.map((p) => (typeof p === "string" ? p.trim() : ""));
	if (queryParams.some((p) => !PARAM.test(p))) return { error: "queryParams" };
	return { name, origins: Array.from(new Set(origins as string[])).sort(), queryParams: Array.from(new Set(queryParams)).sort() };
}

export async function listKeys(scope: BrowserKeyScope): Promise<BrowserKeyRow[]> {
	const rows = await prisma.browserKey.findMany({ where: { databaseConfigId: scope.databaseConfigId }, select: SELECT, orderBy: { createdAt: "asc" } });
	return rows.map(toRow);
}

/** SHIELD: install everything — the environment's live browser keys, and how many sent events since `since`. */
export async function keyUsage(scope: BrowserKeyScope, since: Date): Promise<{ keys: number; used: number }> {
	const [keys, used] = await Promise.all([
		prisma.browserKey.count({ where: { databaseConfigId: scope.databaseConfigId, revokedAt: null } }),
		prisma.browserKey.count({ where: { databaseConfigId: scope.databaseConfigId, revokedAt: null, lastUsedAt: { gte: since } } }),
	]);
	return { keys, used };
}

export class TooManyKeys extends Error {}

export async function createKey(scope: BrowserKeyScope, input: KeyInput): Promise<BrowserKeyRow> {
	const active = await prisma.browserKey.count({ where: { databaseConfigId: scope.databaseConfigId, revokedAt: null } });
	if (active >= BROWSER_LIMITS.keysPerEnvironment) throw new TooManyKeys();
	const row = await prisma.browserKey.create({
		data: { ...input, databaseConfigId: scope.databaseConfigId, publicKey: newBrowserKey(), createdByUserId: scope.userId ?? null },
		select: SELECT,
	});
	return toRow(row);
}

const ownKey = (scope: BrowserKeyScope, id: string) => prisma.browserKey.findFirst({ where: { id, databaseConfigId: scope.databaseConfigId }, select: { id: true, publicKey: true, revokedAt: true } });

/** New settings for a live key; null when it is not the caller's or was revoked. */
export async function updateKey(scope: BrowserKeyScope, id: string, input: KeyInput): Promise<BrowserKeyRow | null> {
	const own = await ownKey(scope, id);
	if (!own || own.revokedAt) return null;
	const row = await prisma.browserKey.update({ where: { id }, data: input, select: SELECT });
	forgetKey(own.publicKey);
	return toRow(row);
}

/** Revokes a key: the ingest refuses it from now on (other pods within the cache time). */
export async function revokeKey(scope: BrowserKeyScope, id: string, now = new Date()): Promise<BrowserKeyRow | null> {
	const own = await ownKey(scope, id);
	if (!own) return null;
	const row = own.revokedAt ? await prisma.browserKey.findUniqueOrThrow({ where: { id }, select: SELECT }) : await prisma.browserKey.update({ where: { id }, data: { revokedAt: now }, select: SELECT });
	forgetKey(own.publicKey);
	return toRow(row);
}

// ---------------------------------------------------------------------------
// The ingest's lookup: by public key, cached briefly, revoked keys refused.

export type ActiveKey = { id: string; databaseConfigId: string; origins: string[]; queryParams: string[] };

export const KEY_CACHE_TTL_MS = 30_000;
const LAST_USED_EVERY_MS = 60 * 60_000;
const cache = new Map<string, { at: number; key: Promise<ActiveKey | null> }>();
const lastUsedWritten = new Map<string, number>();

export function forgetKey(publicKey?: string): void {
	if (publicKey) cache.delete(publicKey);
	else cache.clear();
}

export function findActiveKey(publicKey: string, now = Date.now()): Promise<ActiveKey | null> {
	const hit = cache.get(publicKey);
	if (hit && now - hit.at < KEY_CACHE_TTL_MS) return hit.key;
	const key = prisma.browserKey
		.findUnique({ where: { publicKey }, select: { id: true, databaseConfigId: true, origins: true, queryParams: true, revokedAt: true } })
		.then((row) => (row && !row.revokedAt ? { id: row.id, databaseConfigId: row.databaseConfigId, origins: row.origins, queryParams: row.queryParams } : null))
		.catch((err) => {
			cache.delete(publicKey);
			throw err;
		});
	cache.set(publicKey, { at: now, key });
	if (cache.size > 5_000) cache.delete(cache.keys().next().value as string);
	return key;
}

/** Notes that a key was used, at most once an hour per key and pod; never fails the request. */
export function touchKey(id: string, now = Date.now()): void {
	const last = lastUsedWritten.get(id) ?? 0;
	if (now - last < LAST_USED_EVERY_MS) return;
	lastUsedWritten.set(id, now);
	void prisma.browserKey.update({ where: { id }, data: { lastUsedAt: new Date(now) } }).catch(() => undefined);
}
