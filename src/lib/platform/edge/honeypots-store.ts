import { createHash, randomBytes } from "crypto";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { buildHoneypotHitsQuery, defaultHoneypots, edgeHoneypotsPolicy, hostCrumbHits, honeypotView, parseHoneypotHits, SECRET_RE, type HoneypotHit, type HoneypotSettings, type HoneypotView } from "./honeypots";
import { honeypotV1Fields, honeypotV2Fields, honeypotV2Web, storedControls, type HoneypotControls, type HpSimulate } from "./honeypot-controls";

// SHIELD: dynamic honeypots — the environment's switch, mode and crumb
// secret (stored encrypted, never returned by an API), and the hits Edge
// reported. Server only.
//
// The crumb secret is the environment's one secret for every layer that
// mints crumbs: Edge and the host agent's decoys (cli/internal/crumb). A
// host can need it before anyone set Edge honeypots; then the row is made
// with the secret only, and no person as its author. Such a row is "never
// set" for Edge and the console (Edge keeps following its file), and the
// first save keeps its secret, so Edge and the hosts share one.

/** A row only the crumb secret made (no person saved settings). */
const secretOnly = (row: { updatedByUserId: string | null }) => row.updatedByUserId === null;

export async function getHoneypotSettings(databaseConfigId: string): Promise<HoneypotSettings | null> {
	const row = await prisma.edgeHoneypotSettings.findUnique({ where: { databaseConfigId } });
	if (!row || secretOnly(row)) return null;
	const mode = row.mode === "block" || row.mode === "challenge" ? row.mode : "monitor";
	return { enabled: row.enabled === true, mode };
}

/** Saves the settings; the secret is created on first save and kept. */
export async function saveHoneypotSettings(databaseConfigId: string, userId: string, settings: HoneypotSettings): Promise<HoneypotSettings> {
	const existing = await prisma.edgeHoneypotSettings.findUnique({ where: { databaseConfigId } });
	const secret = existing?.secret || encryptValue(randomBytes(32).toString("base64url"));
	await prisma.edgeHoneypotSettings.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, enabled: settings.enabled, mode: settings.mode, secret, updatedByUserId: userId },
		update: { enabled: settings.enabled, mode: settings.mode, updatedByUserId: userId },
	});
	return (await getHoneypotSettings(databaseConfigId)) ?? defaultHoneypots();
}

/** SHIELD: honeypot controls — a test run is sent to Edge for 10 minutes after it was asked for, and each instance runs it once. */
export const SIMULATE_WINDOW_MS = 10 * 60_000;

/**
 * The edgeHoneypots section for an Edge instance, or undefined when the
 * environment never set honeypots (Edge then follows its file). Throws when
 * the row cannot be read: the policy route fails and Edge keeps what it had.
 *
 * SHIELD: honeypot controls — `v2` (the instance reported honeypots.v2) adds
 * the schema 2 fields; an older instance gets the schema 1 fields only,
 * which it parses strictly.
 */
export async function edgeHoneypotsFor(databaseConfigId: string, v2 = false, now = new Date()): Promise<Record<string, unknown> | undefined> {
	const row = await prisma.edgeHoneypotSettings.findUnique({ where: { databaseConfigId } });
	if (!row || secretOnly(row)) return undefined;
	const secret = row.secret ? decryptValue(row.secret, { logErrors: false }) : "";
	const settings = { enabled: row.enabled === true, mode: row.mode === "block" || row.mode === "challenge" ? row.mode : "monitor" } as HoneypotSettings;
	const base = edgeHoneypotsPolicy(settings, SECRET_RE.test(secret) ? secret : null);
	if (!base || row.controls === null || row.controls === undefined) return base;
	const controls = storedControls(row.controls);
	const simulate: HpSimulate | null = v2 && row.simulateId && row.simulateAt && now.getTime() - row.simulateAt.getTime() < SIMULATE_WINDOW_MS ? { id: row.simulateId, maxLevel: row.simulateLevel ?? 4 } : null;
	const section: Record<string, unknown> = { ...base, ...honeypotV1Fields(controls), ...(v2 ? { ...honeypotV2Fields(controls, simulate), web: honeypotV2Web(controls) } : {}) };
	section.version = `${base.version}-${createHash("sha256").update(JSON.stringify({ c: row.controls, v2, s: simulate?.id ?? "" })).digest("hex").slice(0, 12)}`;
	return section;
}

/** SHIELD: honeypot controls — the panel's settings (defaults until saved). */
export async function getHoneypotControls(databaseConfigId: string): Promise<{ controls: HoneypotControls; saved: boolean }> {
	const row = await prisma.edgeHoneypotSettings.findUnique({ where: { databaseConfigId }, select: { controls: true } });
	return { controls: storedControls(row?.controls), saved: row?.controls !== null && row?.controls !== undefined };
}

/** Saves the panel's settings; the crumb secret is made when missing and kept. */
export async function saveHoneypotControls(databaseConfigId: string, userId: string, controls: HoneypotControls): Promise<HoneypotControls> {
	const existing = await prisma.edgeHoneypotSettings.findUnique({ where: { databaseConfigId } });
	const data = { controls: controls as unknown as object, updatedByUserId: userId };
	if (!existing) await prisma.edgeHoneypotSettings.create({ data: { databaseConfigId, enabled: false, mode: "monitor", secret: encryptValue(randomBytes(32).toString("base64url")), ...data } });
	else await prisma.edgeHoneypotSettings.update({ where: { databaseConfigId }, data: existing.secret ? data : { ...data, secret: encryptValue(randomBytes(32).toString("base64url")) } });
	return (await getHoneypotControls(databaseConfigId)).controls;
}

/** Asks every honeypots.v2 Edge of the environment for one test run (reserved test identity; it never blocks anything). */
export async function requestHoneypotSimulation(databaseConfigId: string, maxLevel: number, now = new Date()): Promise<{ id: string } | null> {
	const row = await prisma.edgeHoneypotSettings.findUnique({ where: { databaseConfigId }, select: { databaseConfigId: true } });
	if (!row) return null;
	const id = `test-${randomBytes(8).toString("hex")}`;
	await prisma.edgeHoneypotSettings.update({ where: { databaseConfigId }, data: { simulateId: id, simulateLevel: maxLevel, simulateAt: now } });
	return { id };
}

/**
 * The environment's crumb secret (base64url, 32 bytes), made once when
 * missing. Throws when it cannot be read or made: the caller then sends
 * none and the host keeps minting with its own key.
 */
export async function crumbSecretFor(databaseConfigId: string): Promise<string> {
	const read = async () => {
		const row = await prisma.edgeHoneypotSettings.findUnique({ where: { databaseConfigId }, select: { secret: true } });
		const secret = row?.secret ? decryptValue(row.secret, { logErrors: false }) : "";
		return { row, secret: SECRET_RE.test(secret) ? secret : "" };
	};
	const first = await read();
	if (first.secret) return first.secret;
	const fresh = encryptValue(randomBytes(32).toString("base64url"));
	if (!first.row) {
		// Two hosts at once: the second create fails on the key and reads the first's.
		await prisma.edgeHoneypotSettings.create({ data: { databaseConfigId, secret: fresh } }).catch(() => undefined);
	} else {
		await prisma.edgeHoneypotSettings.updateMany({ where: { databaseConfigId, secret: "" }, data: { secret: fresh } });
	}
	const again = await read();
	if (!again.secret) throw new Error("The crumb secret could not be made.");
	return again.secret;
}

const CH_SETTINGS = { max_execution_time: 15 };

/** The hits of the last day, grouped for the view. */
export async function readHoneypotView(databaseConfigId: string, end = new Date()): Promise<HoneypotView> {
	const window = { start: new Date(end.getTime() - 24 * 3600 * 1000), end };
	// Loaded here, not at the top: the policy route imports this module and must stay light.
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(databaseConfigId);
	const { sql, params } = buildHoneypotHitsQuery(scope.table, window);
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: CH_SETTINGS });
	if (err) throw new Error("Honeypot hits could not be read.");
	// The hosts' side is added when it can be read; Edge's view never waits on it failing.
	const host = await readHostCrumbs(databaseConfigId, window).catch(() => NO_HOST_CRUMBS);
	return honeypotView([...parseHoneypotHits((Array.isArray(data) ? data : []) as Record<string, unknown>[]), ...host.hits], host.owners);
}

const NO_HOST_CRUMBS = { hits: [] as HoneypotHit[], owners: new Map<string, string>() };

/**
 * The host agents' crumb hits in the window and the environment's host
 * fingerprints (crumb owners that are hosts). Edge's crumbs and the hosts'
 * decoys come from one generator, so they join into one trail.
 */
export async function readHostCrumbs(databaseConfigId: string, window: { start: Date; end: Date }): Promise<{ hits: HoneypotHit[]; owners: Map<string, string> }> {
	const { hostFingerprint } = await import("@/lib/platform/host-agent/crumbs");
	const [hosts, rows] = await Promise.all([
		prisma.hostAgent.findMany({ where: { databaseConfigId }, select: { id: true, deviceId: true, hostname: true }, take: 1000 }),
		prisma.hostDetection.findMany({
			where: { databaseConfigId, at: { gte: window.start, lte: window.end }, crumb: { not: Prisma.DbNull } },
			select: { at: true, hostAgentId: true, remote: true, decoy: true, kind: true, crumb: true, blockId: true },
			orderBy: { at: "desc" },
			take: 500,
		}),
	]);
	const names = new Map(hosts.map((h) => [h.id, h.hostname]));
	const owners = new Map(hosts.map((h) => [hostFingerprint(h.deviceId), h.hostname]));
	const hits = hostCrumbHits(rows.map((r) => ({ at: r.at, hostname: names.get(r.hostAgentId) ?? "", remote: r.remote, decoy: r.decoy, kind: r.kind, crumb: r.crumb, blocked: !!r.blockId })));
	return { hits, owners };
}

/**
 * SHIELD: honeypot controls — the first path segments the app answered
 * through Edge over the last week (status below 400): the real routes decoys
 * must never collide with, and the words Edge learns. At most 200.
 */
export async function readRealPaths(databaseConfigId: string, end = new Date()): Promise<string[]> {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const { EDGE_SERVICE } = await import("@/lib/security/edge-traffic/shared");
	const scope = await traceReadScope(databaseConfigId);
	const sql = `SELECT SpanAttributes['shield360.edge.path'] AS path, count() AS n FROM ${scope.table}
		WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND ServiceName = {service:String}
		AND SpanKind IN ('Server', 'SPAN_KIND_SERVER') AND toUInt16OrZero(SpanAttributes['http.response.status_code']) BETWEEN 200 AND 399
		AND SpanAttributes['shield360.edge.answered'] != 'true' AND path != ''
		GROUP BY path ORDER BY n DESC LIMIT 200`;
	const params = { start: Math.floor(end.getTime() / 1000) - 7 * 86_400, end: Math.ceil(end.getTime() / 1000), service: EDGE_SERVICE };
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: CH_SETTINGS });
	if (err) throw new Error("Real routes could not be read.");
	return (Array.isArray(data) ? data : []).map((r) => String((r as { path?: unknown }).path ?? "")).filter((p) => /^\/[A-Za-z0-9._~-]{0,64}$/.test(p));
}

/** The environment's crumb secret for the preview, or null when none is made yet. */
export async function crumbSecretIfAny(databaseConfigId: string): Promise<Buffer | null> {
	const row = await prisma.edgeHoneypotSettings.findUnique({ where: { databaseConfigId }, select: { secret: true } });
	const secret = row?.secret ? decryptValue(row.secret, { logErrors: false }) : "";
	return SECRET_RE.test(secret) ? Buffer.from(secret, "base64url") : null;
}
