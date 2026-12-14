import { dataCollector, intelligenceDataCollector, OTEL_TRACES_TABLE_NAME } from "@/lib/platform/common";
import { num, type Window } from "@/lib/platform/collector/queries";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { COUNTS_SQL, SOURCES, countsOf, FEED_CATEGORIES, type FeedCategory, type FeedCounts } from "@/lib/platform/compliance/violations-feed";
import { SHIELD360_EVALUATION_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import { EVALUATION_SOURCE } from "@/constants/evaluation-sources";
import { HAS_MODEL_KEY_EXPR, MODEL_EXPR, PROVIDER_EXPR } from "@/lib/platform/cost-of-code/sql";

// SHIELD: compliance per app — the reads narrowed to one app's service name.
//
// Every statement is fixed text; the only values that vary (the window and
// the service name) are ClickHouse query parameters bound by the client,
// never pasted in. The collector tables carry their tenant predicate as every
// collector read does (tenantPredicate refuses anything but a well-formed
// id); the traces and evaluations live in the tenant's own database.
//
//   guard decisions   reported by the app's SDK guards: source 'sdk' and the
//                     guard's client is the app's name (the SDKs send
//                     `shield360.guard.client` = the application name)
//   injection events  the guard check API's detections, whose client is the
//                     label the caller sent (lower-cased by the route)
//   evaluations       evaluations of the app's own spans
//   model calls       the app's spans that called a model, by model and provider
//
// A sequence-policy violation is a coding agent's or a gateway agent's, never
// an app's, so it is not read here.

type Raw = Record<string, string | number>;

const toRows = (data: unknown): Raw[] => (Array.isArray(data) ? (data as Raw[]) : []);
const missingTable = (err: unknown) => /UNKNOWN_TABLE|doesn't exist|does not exist/i.test(err instanceof Error ? err.message : String(err));
const failure = (err: unknown) => (err instanceof Error ? err : new Error(typeof err === "string" ? err : "ClickHouse query failed"));

/** The window as bound parameters (seconds since the epoch, UTC). */
export function windowParams(window: Window): { start: number; end: number } {
	return { start: Math.floor(window.start.getTime() / 1000), end: Math.ceil(window.end.getTime() / 1000) };
}

const WINDOW = "occurred_at >= toDateTime({start:UInt64}) AND occurred_at <= toDateTime({end:UInt64})";
const SPAN_WINDOW = "Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)";

/** The app's guard decisions (sensitive data, AI tools, unapproved models) and injection detections, by category and outcome. */
export function appViolationsSql(tenantId: string): string {
	const guard = SOURCES.find((s) => s.key === "guard")!;
	const injection = SOURCES.find((s) => s.key === "injection")!;
	const tenant = tenantPredicate(tenantId);
	return `SELECT c, ${COUNTS_SQL} FROM (
		SELECT ${guard.categorySql} AS c, ${guard.outcomeSql} AS o FROM ${guard.table} FINAL
			WHERE ${tenant} AND ${WINDOW} AND source = 'sdk' AND lower(client) = lower({app:String})
		UNION ALL
		SELECT ${injection.categorySql} AS c, ${injection.outcomeSql} AS o FROM ${injection.table} FINAL
			WHERE ${tenant} AND ${WINDOW} AND lower(client) = lower({app:String})
	) GROUP BY c`;
}

/** Counts by feed category, in the violations feed's own shape, for the app's events. */
export async function appViolationCounts(tenantId: string, window: Window, serviceName: string): Promise<Partial<Record<FeedCategory, FeedCounts>>> {
	const { data, err } = await intelligenceDataCollector({ query: appViolationsSql(tenantId), query_params: { ...windowParams(window), app: serviceName } }, "query", tenantId);
	if (err && !missingTable(err)) throw failure(err);
	const out: Partial<Record<FeedCategory, FeedCounts>> = {};
	for (const r of toRows(data)) {
		const category = String(r.c ?? "") as FeedCategory;
		if ((FEED_CATEGORIES as readonly string[]).includes(category)) out[category] = countsOf(r);
	}
	return out;
}

const EXCLUDED_EVALUATION_SOURCES = `('${EVALUATION_SOURCE.MANUAL_FEEDBACK}', '${EVALUATION_SOURCE.AUTO_SKIPPED}')`;

/** Evaluations of the app's spans, by evaluation, as the controls' evaluations read counts them. */
export function appEvaluationsSql(): string {
	return `SELECT evaluationData.evaluation AS evaluation, count() AS runs, countIf(evaluationData.verdict = 'yes') AS flagged
		FROM ${SHIELD360_EVALUATION_TABLE_NAME}
		ARRAY JOIN evaluationData
		WHERE created_at >= toDateTime({start:UInt64}) AND created_at <= toDateTime({end:UInt64})
			AND meta['source'] NOT IN ${EXCLUDED_EVALUATION_SOURCES}
			AND span_id IN (SELECT SpanId FROM ${OTEL_TRACES_TABLE_NAME} WHERE ServiceName = {app:String} AND ${SPAN_WINDOW})
		GROUP BY evaluation ORDER BY runs DESC LIMIT 50`;
}

export type EvaluationRuns = { evaluation: string; runs: number; flagged: number }[];

export async function appEvaluationRuns(tenantId: string, window: Window, serviceName: string): Promise<EvaluationRuns> {
	const { data, err } = await dataCollector({ query: appEvaluationsSql(), query_params: { ...windowParams(window), app: serviceName } }, "query", tenantId);
	if (err) {
		if (missingTable(err)) return [];
		throw failure(err);
	}
	return toRows(data).map((r) => ({ evaluation: String(r.evaluation ?? ""), runs: num(r.runs), flagged: num(r.flagged) }));
}

/** The app's model calls in the window, by model and provider, and how many of its spans an evaluation covered. */
export function appModelCallsSql(): string {
	return `SELECT ${MODEL_EXPR} AS model, ${PROVIDER_EXPR} AS provider, count() AS calls
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ServiceName = {app:String} AND ${SPAN_WINDOW} AND ${HAS_MODEL_KEY_EXPR} AND notEmpty(${MODEL_EXPR})
		GROUP BY model, provider ORDER BY calls DESC LIMIT 100`;
}

export type ModelCalls = { model: string; provider: string; calls: number }[];

export async function appModelCalls(tenantId: string, window: Window, serviceName: string): Promise<ModelCalls> {
	const { data, err } = await dataCollector({ query: appModelCallsSql(), query_params: { ...windowParams(window), app: serviceName } }, "query", tenantId);
	if (err) {
		if (missingTable(err)) return [];
		throw failure(err);
	}
	return toRows(data).map((r) => ({ model: String(r.model ?? ""), provider: String(r.provider ?? ""), calls: num(r.calls) }));
}

/** The app's model-calling spans in the window, and how many of them were evaluated. */
export function appEvaluationCoverageSql(): string {
	return `SELECT count() AS spans, countIf(SpanId IN (
			SELECT span_id FROM ${SHIELD360_EVALUATION_TABLE_NAME}
			WHERE created_at >= toDateTime({start:UInt64}) AND meta['source'] NOT IN ${EXCLUDED_EVALUATION_SOURCES}
		)) AS evaluated
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ServiceName = {app:String} AND ${SPAN_WINDOW} AND ${HAS_MODEL_KEY_EXPR} AND notEmpty(${MODEL_EXPR})`;
}

export async function appEvaluationCoverage(tenantId: string, window: Window, serviceName: string): Promise<{ spans: number; evaluated: number }> {
	const { data, err } = await dataCollector({ query: appEvaluationCoverageSql(), query_params: { ...windowParams(window), app: serviceName } }, "query", tenantId);
	if (err) {
		if (missingTable(err)) return { spans: 0, evaluated: 0 };
		throw failure(err);
	}
	const row = toRows(data)[0];
	return { spans: num(row?.spans), evaluated: num(row?.evaluated) };
}
