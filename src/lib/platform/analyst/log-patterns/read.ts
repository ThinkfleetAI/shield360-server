import type { PatternRow } from "./drain";

// SHIELD: AI Defense — log patterns in real time: the one bounded read.
//
// Prod ClickHouse is small, so the miner never reads history: one query per
// scan over the window since the last scan (at most MAX_WINDOW_MS, ending
// LATE_MS ago so late writes are not missed), grouped in ClickHouse by the log
// explorer's masked pattern, capped at MAX_PATTERNS rows, under
// max_execution_time. Only counts, levels, apps and times come back: the
// example line the explorer shows is not read. A template's usual rate is kept
// in Postgres from earlier windows (scan.ts), so a burst needs no baseline scan.

export const MAX_WINDOW_MS = 15 * 60_000;
export const LATE_MS = 30_000;
export const MAX_PATTERNS = 500;
export const READ_SETTINGS = { max_execution_time: 10 };

export type Built = { sql: string; params: Record<string, unknown> };

/** The window's patterns, with the explorer's own mask and level reading. */
export function buildPatternWindowQuery(patternSql: string, levelSql: string, since: Date, until: Date): Built {
	return {
		sql: [
			`SELECT ${patternSql} AS pattern,`,
			`  toUInt64(count()) AS n,`,
			`  groupUniqArray(6)(${levelSql}) AS levels,`,
			`  groupUniqArray(5)(ServiceName) AS services,`,
			`  toUnixTimestamp64Milli(min(Timestamp)) AS firstMs,`,
			`  toUnixTimestamp64Milli(max(Timestamp)) AS lastMs`,
			`FROM otel_logs`,
			`WHERE Timestamp > fromUnixTimestamp64Milli({p_since:Int64}) AND Timestamp <= fromUnixTimestamp64Milli({p_until:Int64}) AND notEmpty(Body)`,
			`GROUP BY pattern`,
			`ORDER BY n DESC`,
			`LIMIT ${MAX_PATTERNS}`,
		].join("\n"),
		params: { p_since: since.getTime(), p_until: until.getTime() },
	};
}

const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.map((x) => String(x ?? "").slice(0, 128)).filter(Boolean).slice(0, max) : []);
const dateOf = (v: unknown, fallback: Date) => {
	const n = Number(v);
	return Number.isFinite(n) && n > 0 ? new Date(n) : fallback;
};

export function toPatternRows(data: unknown, until: Date): PatternRow[] {
	return (Array.isArray(data) ? (data as Record<string, unknown>[]) : [])
		.map((r) => ({
			pattern: String(r.pattern ?? "").slice(0, 500),
			count: Math.max(0, Math.min(Number(r.n) || 0, 2_000_000_000)),
			levels: strings(r.levels, 6),
			services: strings(r.services, 5),
			firstSeen: dateOf(r.firstMs, until),
			lastSeen: dateOf(r.lastMs, until),
		}))
		.filter((r) => r.pattern && r.count > 0);
}

export type WindowReader = (databaseConfigId: string, since: Date, until: Date) => Promise<PatternRow[]>;

/** Reads the environment's own otel_logs; a table not created yet reads as nothing. */
export const liveWindowReader: WindowReader = async (databaseConfigId, since, until) => {
	const [{ LOG_PATTERN_SQL }, { LOG_LEVEL_SQL }, { connectorReadDataCollector }, { isMissingTable }] = await Promise.all([
		import("@/lib/platform/observability"),
		import("@/lib/platform/logs/severity"),
		import("@/lib/platform/common"),
		import("@/lib/platform/clickhouse/errors"),
	]);
	const q = buildPatternWindowQuery(LOG_PATTERN_SQL, LOG_LEVEL_SQL, since, until);
	const { data, err } = await connectorReadDataCollector({ query: q.sql, query_params: q.params, clickhouse_settings: READ_SETTINGS }, "query", databaseConfigId);
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error("Log patterns could not be read.");
	}
	return toPatternRows(data, until);
};
