import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { Params } from "@/lib/infrastructure/sql";

// SHIELD: feature flags — the flags one app evaluates, from its own spans.
// Three ways a span says a flag was evaluated:
//   - the Shield360 SDKs stamp `shield360.flag.<key>` = the served variation
//     on the span active at evaluation (variants.ts);
//   - OpenTelemetry semantic conventions record a `feature_flag.evaluation`
//     (older: `feature_flag`) span event with `feature_flag.key` and
//     `feature_flag.result.variant` (older: `feature_flag.variant`, or the
//     value when there is no variant name);
//   - some instrumentations put the same `feature_flag.*` keys on the span.
// Per flag and variation over the window: how many spans carried it (each
// span once, however many ways it said so), their error rate and p95, and
// throughput. These are the spans the flag was evaluated in, not whole
// traces: the Feature flags page's variant comparison reads whole traces
// with significance tests.

export const APP_FLAG_RANGES = ["1h", "24h", "7d"] as const;
export type AppFlagRange = (typeof APP_FLAG_RANGES)[number];
export const isAppFlagRange = (v: unknown): v is AppFlagRange => typeof v === "string" && (APP_FLAG_RANGES as readonly string[]).includes(v);
const RANGE_MS: Record<AppFlagRange, number> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 7 * 86_400_000 };

export const FLAG_PREFIX = "shield360.flag.";
export const SEMCONV_FLAG_EVENTS = ["feature_flag.evaluation", "feature_flag"] as const;
const MAX_ROWS = 500;
const MAX_KEY = 256;

export type AppFlagVariation = { variation: string; spans: number; errorRate: number; p95: number | null; perMinute: number };
export type AppFlag = { key: string; spans: number; variations: AppFlagVariation[] };

/** The variant an OpenTelemetry `feature_flag.*` map names, newest key first. Fixed SQL. */
const semconvVariant = (map: string) =>
	`multiIf(${map}['feature_flag.result.variant'] != '', ${map}['feature_flag.result.variant'], ${map}['feature_flag.variant'] != '', ${map}['feature_flag.variant'], ${map}['feature_flag.result.value'])`;

export function buildAppFlagsQuery(table: string, service: string, since: Date, until: Date): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const svc = p.add("String", service);
	const from = p.add("Int64", since.getTime());
	const to = p.add("Int64", until.getTime());
	const scope = `ServiceName = ${svc} AND Timestamp >= fromUnixTimestamp64Milli(${from}) AND Timestamp <= fromUnixTimestamp64Milli(${to})`;
	const events = SEMCONV_FLAG_EVENTS.map((e) => `'${e}'`).join(", ");
	const sql = [
		`SELECT flag, variation, uniqExact(SpanId) AS spans, uniqExactIf(SpanId, StatusCode IN ('Error', 'STATUS_CODE_ERROR')) AS errors,`,
		`  quantileTDigest(0.95)(Duration / 1000000) AS p95`,
		`FROM (`,
		`  SELECT substring(k, ${FLAG_PREFIX.length + 1}) AS flag, SpanAttributes[k] AS variation, SpanId, StatusCode, Duration`,
		`  FROM ${table} ARRAY JOIN mapKeys(SpanAttributes) AS k`,
		`  WHERE ${scope} AND startsWith(k, '${FLAG_PREFIX}')`,
		`  UNION ALL`,
		`  SELECT SpanAttributes['feature_flag.key'] AS flag, ${semconvVariant("SpanAttributes")} AS variation, SpanId, StatusCode, Duration`,
		`  FROM ${table}`,
		`  WHERE ${scope} AND SpanAttributes['feature_flag.key'] != ''`,
		`  UNION ALL`,
		`  SELECT ea['feature_flag.key'] AS flag, ${semconvVariant("ea")} AS variation, SpanId, StatusCode, Duration`,
		`  FROM ${table} ARRAY JOIN Events.Name AS en, Events.Attributes AS ea`,
		`  WHERE ${scope} AND en IN (${events}) AND ea['feature_flag.key'] != ''`,
		`)`,
		`WHERE flag != '' AND variation != '' AND length(flag) <= ${MAX_KEY} AND length(variation) <= ${MAX_KEY}`,
		`GROUP BY flag, variation`,
		`ORDER BY flag, spans DESC`,
		`LIMIT ${MAX_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Rows to flags, each with its variations, the most-evaluated flag first. */
export function toAppFlags(rows: Record<string, unknown>[], minutes = 0): AppFlag[] {
	const byKey = new Map<string, AppFlag>();
	for (const r of rows) {
		const key = String(r.flag ?? "");
		if (!key) continue;
		const spans = Number(r.spans) || 0;
		const p95 = r.p95 == null ? NaN : Number(r.p95);
		const flag = byKey.get(key) || { key, spans: 0, variations: [] };
		flag.spans += spans;
		flag.variations.push({ variation: String(r.variation ?? ""), spans, errorRate: spans ? (Number(r.errors) || 0) / spans : 0, p95: Number.isFinite(p95) ? p95 : null, perMinute: minutes > 0 ? spans / minutes : 0 });
		byKey.set(key, flag);
	}
	return [...byKey.values()].sort((a, b) => b.spans - a.spans || a.key.localeCompare(b.key));
}

export async function appFlags(tenantId: string, service: string, range: AppFlagRange, now = new Date()): Promise<{ range: AppFlagRange; flags: AppFlag[] }> {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(tenantId);
	const q = buildAppFlagsQuery(scope.table, service, new Date(now.getTime() - RANGE_MS[range]), now);
	const { err, data } = await queryScopedTracesSql(q.sql, scope, tenantId, { query_params: q.params, clickhouse_settings: { max_execution_time: 15 } });
	if (err) {
		if (isMissingTable(err)) return { range, flags: [] };
		throw new Error(typeof err === "string" ? err : "flag evaluations could not be read");
	}
	return { range, flags: toAppFlags((data as Record<string, unknown>[]) || [], RANGE_MS[range] / 60_000) };
}
