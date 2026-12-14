import prisma from "@/lib/prisma";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { aggregateStats, edgeStatsQuery, raspStatsQuery, STAT_LAYERS, STAT_SETTINGS, statTargets, statWindow, type Built, type DayStat } from "./effectiveness";
import { readExposures } from "./exposure-read";

// SHIELD: virtual patching — effectiveness, the scheduled step (the counting
// is effectiveness.ts). It runs in the auto-retire job after auto-protect,
// serialized per environment: for each environment with protections in
// force, read its exposures (for the rules and classes each record is
// counted by), run one grouped Edge read and one grouped RASP read over
// yesterday and today (UTC), and upsert a row per protection and day. A
// source that cannot be read writes nothing for its protections, so a gap is
// never stored as zero attempts.

export type StatsResult = { databaseConfigId: string; written: number; skipped?: "no_records" | "no_targets"; unavailable: ("edge" | "rasp")[] };

const missing = (err: unknown) => isMissingTable(err) || isMissingTable((err as { cause?: unknown })?.cause);

/** SHIELD: also the promotion spike read (promote-run.ts). */
export async function edgeRows(databaseConfigId: string, build: (table: string) => Built | null): Promise<Record<string, unknown>[]> {
	// Loaded here: the traces reader pulls in the server's ClickHouse client.
	const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(databaseConfigId);
	const built = build(scope.table);
	if (!built) return [];
	const { data, err } = await queryScopedTracesSql(built.sql, scope, databaseConfigId, { query_params: built.params, clickhouse_settings: STAT_SETTINGS });
	if (err) throw Object.assign(new Error("Edge attempts could not be read."), { cause: err });
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
}

async function raspRows(tenantId: string, built: Built): Promise<Record<string, unknown>[]> {
	if (!built.sql.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query: built.sql, query_params: built.params, clickhouse_settings: STAT_SETTINGS }, "query", tenantId);
	if (err) throw Object.assign(new Error("RASP attempts could not be read."), { cause: err });
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
}

/** One environment's attempts for yesterday and today, written per protection and day. */
export async function recordStatsForEnvironment(databaseConfigId: string, now = new Date()): Promise<StatsResult> {
	const base: StatsResult = { databaseConfigId, written: 0, unavailable: [] };
	const records = await prisma.virtualPatchProtection.findMany({
		where: { databaseConfigId, retiredAt: null, layer: { in: [...STAT_LAYERS] } },
		select: { id: true, advisory: true, asset: true, layer: true },
		orderBy: { createdAt: "asc" },
		take: 2000,
	});
	if (!records.length) return { ...base, skipped: "no_records" };
	const list = await readExposures(databaseConfigId, now);
	const targets = statTargets(records, list.exposures);
	if (!targets.length) return { ...base, skipped: "no_targets" };
	const { days, start, end } = statWindow(now);
	const stats: DayStat[] = [];

	const edge = edgeStatsQuery("", targets, start, end);
	if (edge) {
		try {
			const rows = await edgeRows(databaseConfigId, (table) => edgeStatsQuery(table, targets, start, end)?.built ?? null);
			stats.push(...aggregateStats(edge.targets, rows, days, true));
		} catch (err) {
			if (missing(err)) stats.push(...aggregateStats(edge.targets, [], days, true));
			else base.unavailable.push("edge");
		}
	}
	const rasp = raspStatsQuery(databaseConfigId, targets, start, end);
	if (rasp) {
		try {
			stats.push(...aggregateStats(rasp.targets, await raspRows(databaseConfigId, rasp.built), days, false));
		} catch (err) {
			if (missing(err)) stats.push(...aggregateStats(rasp.targets, [], days, false));
			else base.unavailable.push("rasp");
		}
	}

	for (const s of stats) {
		const day = new Date(`${s.day}T00:00:00.000Z`);
		const counts = { monitored: s.monitored, blocked: s.blocked, clients: s.clients };
		await prisma.virtualPatchProtectionStat.upsert({
			where: { protectionId_day: { protectionId: s.protectionId, day } },
			create: { databaseConfigId, protectionId: s.protectionId, advisory: s.advisory, asset: s.asset, layer: s.layer, basis: s.basis, day, ...counts },
			update: counts,
		});
		base.written += 1;
	}
	return base;
}

/** Every environment with protections in force, one after another; one failing does not stop the rest. */
export async function recordStatsForAll(now = new Date()) {
	const rows = await prisma.virtualPatchProtection.findMany({ where: { retiredAt: null, layer: { in: [...STAT_LAYERS] } }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take: 5000 });
	let environments = 0;
	let written = 0;
	let failed = 0;
	for (const { databaseConfigId } of rows) {
		if (!isValidTenantId(databaseConfigId)) continue;
		environments += 1;
		try {
			const result = await recordStatsForEnvironment(databaseConfigId, now);
			written += result.written;
			if (result.unavailable.length) failed += 1;
		} catch (err) {
			consoleLog(`Known CVEs effectiveness failed for ${databaseConfigId}: ${err instanceof Error ? err.name : "error"}`);
			failed += 1;
		}
	}
	return { environments, written, failed };
}
