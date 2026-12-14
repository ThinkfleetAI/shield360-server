// SHIELD: how long the raw telemetry tables keep their rows.
//
// The OpenTelemetry tables delete rows after their TTL (`ttl: 730h` in the
// collector config, OTEL_TTL_HOURS), so a window longer than that can only show
// what is still there. Rollups and summaries keep longer (90 days and more),
// which is why the range picker offers 3M at all. Pages that read the raw
// tables use this to say so rather than show 30 days under a "3M" label.
//
// The TTL is read from the table itself, since an operator can change it and a
// tenant's database may have been created with another value; the configured
// default stands in when it cannot be read.

import { OTEL_TABLES, OTEL_TTL_HOURS } from "./schema";

export type RawSignal = "traces" | "logs" | "metrics";

const HOUR_MS = 60 * 60 * 1000;

/** The retention the collector config sets, when a table's TTL cannot be read. */
export const DEFAULT_RAW_RETENTION_MS = OTEL_TTL_HOURS * HOUR_MS;

/** The tables each signal's raw rows live in. */
export const RAW_SIGNAL_TABLES: Record<RawSignal, readonly string[]> = {
	traces: [OTEL_TABLES.traces],
	logs: [OTEL_TABLES.logs],
	metrics: [
		OTEL_TABLES.metricsGauge,
		OTEL_TABLES.metricsSum,
		OTEL_TABLES.metricsHistogram,
		OTEL_TABLES.metricsExponentialHistogram,
		OTEL_TABLES.metricsSummary,
	],
};

export function isRawSignal(signal: string): signal is RawSignal {
	return Object.prototype.hasOwnProperty.call(RAW_SIGNAL_TABLES, signal);
}

const UNIT_MS: Record<string, number> = {
	second: 1000,
	minute: 60 * 1000,
	hour: HOUR_MS,
	day: 24 * HOUR_MS,
	week: 7 * 24 * HOUR_MS,
	month: 30 * 24 * HOUR_MS,
	quarter: 91 * 24 * HOUR_MS,
	year: 365 * 24 * HOUR_MS,
};

/** Split on commas that are not inside parentheses or quotes. */
function splitTopLevel(text: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let quote: string | null = null;
	let current = "";
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (quote) {
			if (ch === "\\") {
				current += ch + (text[i + 1] ?? "");
				i += 1;
				continue;
			}
			if (ch === quote) quote = null;
		} else if (ch === "'" || ch === "`" || ch === '"') {
			quote = ch;
		} else if (ch === "(") {
			depth += 1;
		} else if (ch === ")") {
			depth -= 1;
		} else if (ch === "," && depth === 0) {
			parts.push(current);
			current = "";
			continue;
		}
		current += ch;
	}
	if (current.trim()) parts.push(current);
	return parts;
}

/**
 * How long a table keeps rows before its TTL deletes them, from the table's
 * `engine_full` (`… TTL toDateTime(Timestamp) + toIntervalHour(730) SETTINGS …`).
 * Rules that move or recompress rows rather than delete them do not count.
 * Undefined when the table has no delete TTL.
 */
export function parseDeleteTtlMs(engineFull: string | null | undefined): number | undefined {
	if (!engineFull) return undefined;
	const match = /\sTTL\s+([\s\S]*?)(?:\s+SETTINGS\s|$)/i.exec(` ${engineFull}`);
	if (!match) return undefined;
	let shortest: number | undefined;
	for (const rule of splitTopLevel(match[1])) {
		if (/\b(TO\s+(DISK|VOLUME)|RECOMPRESS|GROUP\s+BY)\b/i.test(rule)) continue;
		let ms = 0;
		const intervals =
			/toInterval(Second|Minute|Hour|Day|Week|Month|Quarter|Year)\(\s*(\d+)\s*\)|INTERVAL\s+(\d+)\s+(SECOND|MINUTE|HOUR|DAY|WEEK|MONTH|QUARTER|YEAR)S?\b/gi;
		let interval: RegExpExecArray | null;
		while ((interval = intervals.exec(rule)) !== null) {
			const unit = (interval[1] || interval[4]).toLowerCase();
			const amount = Number(interval[2] || interval[3]);
			ms += amount * UNIT_MS[unit];
		}
		if (ms > 0 && (shortest === undefined || ms < shortest)) shortest = ms;
	}
	return shortest;
}

type CacheEntry = { value: Partial<Record<RawSignal, number | null>>; expiresAt: number };

const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, CacheEntry>();

function cacheKey(databaseConfigId?: string) {
	return databaseConfigId || "current";
}

/**
 * How long each signal's raw rows are kept in `databaseConfigId`'s database,
 * in milliseconds: the shortest delete TTL among the signal's tables. `null`
 * when the tables keep rows indefinitely. Falls back to the configured default
 * when the tables cannot be read (not created yet, no access).
 */
export async function rawRetentionMs(
	databaseConfigId?: string
): Promise<Record<RawSignal, number | null>> {
	const key = cacheKey(databaseConfigId);
	const cached = cache.get(key);
	if (cached && cached.expiresAt > Date.now()) {
		return withDefaults(cached.value);
	}

	const value: Partial<Record<RawSignal, number | null>> = {};
	try {
		// Imported here, as in tables.ts, so this module stays free of the
		// session stack that common.ts pulls in.
		const { connectorDataCollector } = await import("@/lib/platform/common");
		const names = Object.values(RAW_SIGNAL_TABLES)
			.flat()
			.map((name) => `'${name}'`)
			.join(", ");
		const { err, data } = await connectorDataCollector(
			{
				query: `SELECT name, engine_full FROM system.tables WHERE database = currentDatabase() AND name IN (${names})`,
			},
			"query",
			databaseConfigId
		);
		if (!err && Array.isArray(data)) {
			const byTable = new Map(
				(data as Array<{ name: string; engine_full: string }>).map((row) => [
					row.name,
					parseDeleteTtlMs(row.engine_full) ?? null,
				])
			);
			for (const [signal, tables] of Object.entries(RAW_SIGNAL_TABLES) as Array<
				[RawSignal, readonly string[]]
			>) {
				const present = tables.filter((table) => byTable.has(table));
				if (!present.length) continue;
				const limits = present
					.map((table) => byTable.get(table))
					.filter((ms): ms is number => typeof ms === "number");
				value[signal] = limits.length ? Math.min(...limits) : null;
			}
		}
	} catch {
		// The default stands in.
	}
	// A failed read is remembered too, so a database that cannot be read is
	// not asked again on every page load.
	cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
	return withDefaults(value);
}

/** The last value read for a database, without reading it again. */
export function knownRawRetentionMs(
	signal: RawSignal,
	databaseConfigId?: string
): number | null | undefined {
	const cached = cache.get(cacheKey(databaseConfigId));
	return cached ? withDefaults(cached.value)[signal] : undefined;
}

function withDefaults(
	value: Partial<Record<RawSignal, number | null>>
): Record<RawSignal, number | null> {
	return {
		traces: value.traces !== undefined ? value.traces : DEFAULT_RAW_RETENTION_MS,
		logs: value.logs !== undefined ? value.logs : DEFAULT_RAW_RETENTION_MS,
		metrics: value.metrics !== undefined ? value.metrics : DEFAULT_RAW_RETENTION_MS,
	};
}

/** SHIELD: log retention — read a database's TTLs again next time, after they were changed. */
export function forgetRawRetention(databaseConfigId?: string) {
	cache.delete(cacheKey(databaseConfigId));
}

/** Test-only. */
export function __clearRawRetentionCache() {
	cache.clear();
}
