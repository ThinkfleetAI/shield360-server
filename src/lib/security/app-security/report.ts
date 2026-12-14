import { EVALUATION_SOURCE } from "@/constants/evaluation-sources";
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { OUTCOME_SQL } from "@/lib/platform/compliance/guard-events";
import { bucketExpression, bucketOf, ch, num, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_SERVICE_NAME, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { INSPECTION_FINDINGS_TABLE } from "@/lib/platform/connectors/inspection/findings";
import { SHIELD360_EVALUATION_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import { HAS_LLM_SPAN_SQL } from "@/lib/platform/generation-health/sql";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { isValidTimeZone } from "@/lib/timezone";
import { GUARD_APP_SQL, INJECTION_APP_SQL, isValidAppName } from "@/lib/security/app-identity";

// SHIELD: security per app — everything Shield360 recorded about one app's
// security, for the app's Security tab: what guards blocked, redacted or
// warned about, prompt injection found, evaluations that failed and sensitive
// data found in its stored content, over a window, with a trend and the rules
// hit most.
//
// An app is its service.name (lib/security/app-identity.ts). Its records come
// from SDKs and the guard check API, which run in servers and containers, so
// the host and user on them are the container's, not people's: nothing here
// counts people or computers. The app's own volume is its calls (LLM spans)
// and requests (root spans).
//
// The name is always a bound parameter ({app:String}), never part of the
// query text; times are ones we produced. Collector tables carry the tenant's
// predicate; the trace, evaluation and findings tables are read on the
// tenant's own connection. A section the caller may not read is not queried.

export type AppSecuritySections = {
	guard: boolean;
	injection: boolean;
	evaluations: boolean;
	findings: boolean;
	calls: boolean;
};

export type AppSecurityReport = {
	app: string;
	/** LLM spans and root spans in the window; null when not readable. */
	traffic: { calls: number; requests: number } | null;
	guard: {
		events: number;
		blocked: number;
		redacted: number;
		warned: number;
		byKind: { kind: string; events: number; blocked: number }[];
		byGuard: { guard: string; events: number }[];
	} | null;
	injection: {
		events: number;
		blocked: number;
		warned: number;
		byCategory: { category: string; events: number }[];
		topRules: { rule: string; events: number }[];
	} | null;
	evaluations: {
		evaluated: number;
		failed: number;
		byType: { evaluation: string; evaluated: number; failed: number }[];
	} | null;
	findings: {
		findings: number;
		distinctValues: number;
		byEntity: { entity: string; severity: string; findings: number }[];
	} | null;
	trend: { bucket: string; guard: number; injection: number; evaluations: number }[];
	/** Sections whose data is not there yet (no table) or could not be read. */
	unavailable: (keyof AppSecuritySections)[];
};

const TOP = 10;
const EXCLUDED_EVAL_SOURCES = `('${EVALUATION_SOURCE.MANUAL_FEEDBACK}', '${EVALUATION_SOURCE.AUTO_SKIPPED}')`;

type Params = { app: string } | undefined;

/** A collector-table read, refused without the tenant's predicate, with the app bound. */
async function readShared<T>(query: string, tenantId: string, params: Params): Promise<T[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, ...(params ? { query_params: params } : {}) }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (data || []) as T[];
}

/** A read of a table in the tenant's own database, with the app bound. */
async function readOwn<T>(query: string, tenantId: string, params: Params): Promise<T[]> {
	const { data, err } = await connectorDataCollector({ query, ...(params ? { query_params: params } : {}) }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (data || []) as T[];
}

/** The queries, built without running them, so their shape is tested on its own. */
export function appSecurityQueries(tenantId: string, window: Window, zone = "UTC") {
	const t = tenantPredicate(tenantId);
	const { interval, label } = bucketOf(window);
	const tz = isValidTimeZone(zone) ? zone : "UTC";
	const occurred = `occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`;
	const guardFrom = `FROM ${COLLECTOR_TABLES.guardEvents} FINAL WHERE ${t} AND ${occurred} AND ${GUARD_APP_SQL} = {app:String}`;
	const injectionFrom = `FROM ${COLLECTOR_TABLES.injectionEvents} FINAL WHERE ${t} AND ${occurred} AND ${INJECTION_APP_SQL} = {app:String}`;
	const evalWhere = `created_at >= ${ch(window.start)} AND created_at <= ${ch(window.end)}
		AND meta['service.name'] = {app:String} AND meta['source'] NOT IN ${EXCLUDED_EVAL_SOURCES}`;
	return {
		guardSummary: `SELECT count() AS events, countIf(${OUTCOME_SQL} = 'blocked') AS blocked, countIf(${OUTCOME_SQL} = 'redacted') AS redacted,
			countIf(${OUTCOME_SQL} IN ('warned', 'warned-sent')) AS warned ${guardFrom}`,
		guardByKind: `SELECT arrayJoin(splitByChar(',', kinds)) AS kind, count() AS events, countIf(${OUTCOME_SQL} = 'blocked') AS blocked
			${guardFrom} AND kinds != '' GROUP BY kind ORDER BY events DESC LIMIT ${TOP}`,
		guardByName: `SELECT guard_name AS guard, count() AS events ${guardFrom} AND guard_name != '' GROUP BY guard ORDER BY events DESC LIMIT ${TOP}`,
		guardTrend: `SELECT ${bucketExpression("occurred_at", interval, label, tz)} AS bucket, count() AS n ${guardFrom} GROUP BY bucket ORDER BY bucket`,
		injectionSummary: `SELECT count() AS events, countIf(action = 'block') AS blocked, countIf(action = 'warn') AS warned ${injectionFrom}`,
		injectionByCategory: `SELECT arrayJoin(splitByChar(',', categories)) AS category, count() AS events
			${injectionFrom} AND categories != '' GROUP BY category ORDER BY events DESC LIMIT ${TOP}`,
		injectionRules: `SELECT arrayJoin(splitByChar(',', rules)) AS rule, count() AS events
			${injectionFrom} AND rules != '' GROUP BY rule ORDER BY events DESC LIMIT ${TOP}`,
		injectionTrend: `SELECT ${bucketExpression("occurred_at", interval, label, tz)} AS bucket, count() AS n ${injectionFrom} GROUP BY bucket ORDER BY bucket`,
		evaluationsByType: `SELECT evaluationData.evaluation AS evaluation, uniqExact(id) AS evaluated, uniqExactIf(id, evaluationData.verdict = 'yes') AS failed
			FROM ${SHIELD360_EVALUATION_TABLE_NAME} ARRAY JOIN evaluationData
			WHERE ${evalWhere}
			GROUP BY evaluation ORDER BY failed DESC, evaluated DESC LIMIT 20`,
		evaluationsTotals: `SELECT uniqExact(id) AS evaluated, uniqExactIf(id, has(evaluationData.verdict, 'yes')) AS failed
			FROM ${SHIELD360_EVALUATION_TABLE_NAME} WHERE ${evalWhere}`,
		evaluationsTrend: `SELECT ${bucketExpression("created_at", interval, label, tz)} AS bucket, uniqExact(id) AS n
			FROM ${SHIELD360_EVALUATION_TABLE_NAME} WHERE ${evalWhere} AND has(evaluationData.verdict, 'yes') GROUP BY bucket ORDER BY bucket`,
		findings: `SELECT entity, any(severity) AS severity, count() AS findings, uniqExact(match_hash) AS distinct_values
			FROM ${INSPECTION_FINDINGS_TABLE} FINAL
			WHERE ${t} AND found_at >= ${ch(window.start)} AND found_at <= ${ch(window.end)} AND service_name = {app:String}
			GROUP BY entity ORDER BY findings DESC LIMIT 20`,
		traffic: `SELECT countIf(${HAS_LLM_SPAN_SQL}) AS calls, countIf(ParentSpanId = '') AS requests
			FROM ${OTEL_TABLES.traces}
			WHERE Timestamp >= ${ch(window.start)} AND Timestamp <= ${ch(window.end)} AND ServiceName = {app:String}`,
	};
}

/**
 * The apps security records and telemetry name in a window, for the pickers:
 * apps with guard decisions, injection detections or findings, and services
 * with LLM spans (people's own tools and the collector left out).
 */
export function appListQueries(tenantId: string, window: Window) {
	const t = tenantPredicate(tenantId);
	const occurred = `occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`;
	return {
		guard: `SELECT DISTINCT ${GUARD_APP_SQL} AS app FROM ${COLLECTOR_TABLES.guardEvents} FINAL WHERE ${t} AND ${occurred} AND ${GUARD_APP_SQL} != '' LIMIT 200`,
		injection: `SELECT DISTINCT ${INJECTION_APP_SQL} AS app FROM ${COLLECTOR_TABLES.injectionEvents} FINAL WHERE ${t} AND ${occurred} AND ${INJECTION_APP_SQL} != '' LIMIT 200`,
		findings: `SELECT DISTINCT service_name AS app FROM ${INSPECTION_FINDINGS_TABLE} FINAL
			WHERE ${t} AND found_at >= ${ch(window.start)} AND found_at <= ${ch(window.end)} AND service_name != '' LIMIT 200`,
		traces: `SELECT DISTINCT ServiceName AS app FROM ${OTEL_TABLES.traces}
			WHERE Timestamp >= ${ch(window.start)} AND Timestamp <= ${ch(window.end)}
				AND ServiceName != '' AND ServiceName != '${COLLECTOR_SERVICE_NAME}'
				AND ResourceAttributes['shield360.collector.id'] = ''
				AND ${HAS_LLM_SPAN_SQL}
			LIMIT 200`,
	};
}

type Section = keyof AppSecuritySections;

/** Runs one section; a missing table or a failed read marks it unavailable rather than failing the tab. */
async function section<T>(name: Section, unavailable: Section[], run: () => Promise<T>): Promise<T | null> {
	try {
		return await run();
	} catch (err) {
		if (!unavailable.includes(name)) unavailable.push(name);
		if (!isMissingTable(err)) {
			// The kind of failure only.
			const { consoleLog } = await import("@/utils/log");
			consoleLog(`App security read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
		}
		return null;
	}
}

export async function getAppSecurityReport(
	tenantId: string,
	window: Window,
	app: string,
	sections: AppSecuritySections,
	zone = "UTC"
): Promise<AppSecurityReport> {
	if (!isValidAppName(app)) throw new Error("An app security report was asked for without a valid app.");
	const q = appSecurityQueries(tenantId, window, zone);
	const params = { app };
	const unavailable: Section[] = [];
	type Row = Record<string, string | number>;

	const [guard, injection, evaluations, findings, traffic] = await Promise.all([
		sections.guard
			? section("guard", unavailable, async () => {
					const [summary, byKind, byGuard, trend] = await Promise.all([
						readShared<Row>(q.guardSummary, tenantId, params),
						readShared<Row>(q.guardByKind, tenantId, params),
						readShared<Row>(q.guardByName, tenantId, params),
						readShared<Row>(q.guardTrend, tenantId, params),
					]);
					const s = summary[0] || {};
					return {
						data: {
							events: num(s.events),
							blocked: num(s.blocked),
							redacted: num(s.redacted),
							warned: num(s.warned),
							byKind: byKind.map((r) => ({ kind: String(r.kind), events: num(r.events), blocked: num(r.blocked) })),
							byGuard: byGuard.map((r) => ({ guard: String(r.guard), events: num(r.events) })),
						},
						trend,
					};
				})
			: null,
		sections.injection
			? section("injection", unavailable, async () => {
					const [summary, byCategory, rules, trend] = await Promise.all([
						readShared<Row>(q.injectionSummary, tenantId, params),
						readShared<Row>(q.injectionByCategory, tenantId, params),
						readShared<Row>(q.injectionRules, tenantId, params),
						readShared<Row>(q.injectionTrend, tenantId, params),
					]);
					const s = summary[0] || {};
					return {
						data: {
							events: num(s.events),
							blocked: num(s.blocked),
							warned: num(s.warned),
							byCategory: byCategory.map((r) => ({ category: String(r.category), events: num(r.events) })),
							topRules: rules.map((r) => ({ rule: String(r.rule), events: num(r.events) })),
						},
						trend,
					};
				})
			: null,
		sections.evaluations
			? section("evaluations", unavailable, async () => {
					const [totals, byType, trend] = await Promise.all([
						readOwn<Row>(q.evaluationsTotals, tenantId, params),
						readOwn<Row>(q.evaluationsByType, tenantId, params),
						readOwn<Row>(q.evaluationsTrend, tenantId, params),
					]);
					const s = totals[0] || {};
					return {
						data: {
							evaluated: num(s.evaluated),
							failed: num(s.failed),
							byType: byType.map((r) => ({ evaluation: String(r.evaluation), evaluated: num(r.evaluated), failed: num(r.failed) })),
						},
						trend,
					};
				})
			: null,
		sections.findings
			? section("findings", unavailable, async () => {
					const rows = await readOwn<Row>(q.findings, tenantId, params);
					return {
						findings: rows.reduce((sum, r) => sum + num(r.findings), 0),
						distinctValues: rows.reduce((sum, r) => sum + num(r.distinct_values), 0),
						byEntity: rows.map((r) => ({ entity: String(r.entity), severity: String(r.severity), findings: num(r.findings) })),
					};
				})
			: null,
		sections.calls
			? section("calls", unavailable, async () => {
					const [row] = await readOwn<Row>(q.traffic, tenantId, params);
					return { calls: num(row?.calls), requests: num(row?.requests) };
				})
			: null,
	]);

	return {
		app,
		traffic,
		guard: guard?.data ?? null,
		injection: injection?.data ?? null,
		evaluations: evaluations?.data ?? null,
		findings,
		trend: mergeTrend(guard?.trend || [], injection?.trend || [], evaluations?.trend || []),
		unavailable,
	};
}

/** The three per-bucket counts as one series, in bucket order. */
export function mergeTrend(
	guard: Record<string, string | number>[],
	injection: Record<string, string | number>[],
	evaluations: Record<string, string | number>[]
): AppSecurityReport["trend"] {
	const buckets = new Map<string, { bucket: string; guard: number; injection: number; evaluations: number }>();
	const add = (rows: Record<string, string | number>[], key: "guard" | "injection" | "evaluations") => {
		for (const row of rows) {
			const bucket = String(row.bucket ?? "");
			if (!bucket) continue;
			const point = buckets.get(bucket) ?? { bucket, guard: 0, injection: 0, evaluations: 0 };
			point[key] += num(row.n);
			buckets.set(bucket, point);
		}
	};
	add(guard, "guard");
	add(injection, "injection");
	add(evaluations, "evaluations");
	return Array.from(buckets.values()).sort((a, b) => a.bucket.localeCompare(b.bucket));
}

/** The apps to offer in a picker, most-named first then by name, de-duplicated. */
export async function listSecurityApps(tenantId: string, window: Window): Promise<string[]> {
	const q = appListQueries(tenantId, window);
	const reads = await Promise.all([
		readShared<{ app: string }>(q.guard, tenantId, undefined).catch(() => []),
		readShared<{ app: string }>(q.injection, tenantId, undefined).catch(() => []),
		readShared<{ app: string }>(q.findings, tenantId, undefined).catch(() => []),
		readOwn<{ app: string }>(q.traces, tenantId, undefined).catch(() => []),
	]);
	const names = new Set<string>();
	for (const rows of reads) for (const row of rows) if (isValidAppName(row.app)) names.add(row.app);
	return Array.from(names).sort((a, b) => a.localeCompare(b)).slice(0, 500);
}
