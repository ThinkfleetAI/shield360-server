import { intelligenceDataCollector } from "@/lib/platform/common";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { QueryParams, type Sql, type Window } from "@/lib/platform/releases/sql";
import { isoOf } from "@/lib/platform/releases/read";
import { FEEDBACK_TABLE } from "./model";

// SHIELD: user feedback — what the Feedback tab and a trace's detail show.
//
// Every read names the tenant (the environment's database config) and binds
// every value a caller supplies. Scores are on the 0–1 scale (model.ts).
// Comments are an end user's own words: only the per-trace read returns them,
// and its route asks for the permission to read request contents.

export const FEEDBACK_MAX_DAYS = 90;
export const FEEDBACK_DEFAULT_DAYS = 30;
const MAX_ROWS = 200;
const WORST = 20;
const FLAG_PREFIX = "shield360.flag.";
const READ_SECONDS = 20;

export type FeedbackTotals = { rated: number; score: number | null; positive: number; negative: number; comments: number; withheld: number };
export type FeedbackSummary = {
	window: { start: string; end: string; days: number };
	apps: { app: string; rated: number }[];
	totals: FeedbackTotals;
	daily: { day: string; rated: number; score: number | null }[];
	worst: { traceId: string; spanId: string; rated: number; score: number | null; last: string }[];
	byRelease: { release: string; rated: number; score: number | null }[];
	byVariant: { flag: string; variant: string; rated: number; score: number | null }[];
};

export type TraceFeedback = {
	feedbackId: string;
	spanId: string;
	createdAt: string;
	score: number;
	scale: string;
	normalised: number;
	comment: string;
	commentWithheld: boolean;
	release: string;
	metadata: Record<string, string>;
};

export type FeedbackReader = {
	read(tenantId: string, query: Sql): Promise<Record<string, unknown>[]>;
	tracesTable(tenantId: string): Promise<string>;
};

const MISSING_TABLE = /UNKNOWN_TABLE|doesn't exist|does not exist/i;

export const liveFeedbackReader: FeedbackReader = {
	async read(tenantId, query) {
		const { data, err } = await intelligenceDataCollector(
			{ query: query.sql, query_params: query.params, clickhouse_settings: { max_execution_time: READ_SECONDS } },
			"query",
			tenantId
		);
		if (err) {
			if (MISSING_TABLE.test(String(err))) return [];
			throw new Error(typeof err === "string" ? err : "Feedback could not be read.");
		}
		return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
	},
	async tracesTable(tenantId) {
		const { traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
		return (await traceReadScope(tenantId)).table;
	},
};

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};
const score = (value: unknown, rated: number) => {
	if (!rated || value === null || value === undefined || value === "") return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
};
const str = (value: unknown) => (value === null || value === undefined ? "" : String(value));

/** The rows a summary reads: tenant, window and (when given) one application. */
function scopeWhere(params: QueryParams, tenantId: string, window: Window, app: string): string {
	const parts = [
		`database_config_id = ${params.add("String", tenantId)}`,
		`created_at >= fromUnixTimestamp64Milli(${params.add("Int64", window.start.getTime())})`,
		`created_at < fromUnixTimestamp64Milli(${params.add("Int64", window.end.getTime())})`,
	];
	if (app) parts.push(`service_name = ${params.add("String", app)}`);
	return parts.join(" AND ");
}

export function feedbackQueries(tenantId: string, window: Window, app: string, tracesTable: string) {
	const q = (build: (params: QueryParams) => string): Sql => {
		const params = new QueryParams();
		const sql = build(params);
		return { sql, params: params.values };
	};
	return {
		apps: q(
			(p) => `SELECT service_name AS app, count() AS rated FROM ${FEEDBACK_TABLE} FINAL WHERE ${scopeWhere(p, tenantId, window, "")} GROUP BY app ORDER BY rated DESC LIMIT ${MAX_ROWS}`
		),
		totals: q(
			(p) => `SELECT count() AS rated, avg(normalised) AS score, countIf(normalised >= 0.75) AS positive, countIf(normalised <= 0.25) AS negative,
	countIf(comment != '') AS comments, countIf(comment_withheld = 1) AS withheld
FROM ${FEEDBACK_TABLE} FINAL WHERE ${scopeWhere(p, tenantId, window, app)}`
		),
		daily: q(
			(p) => `SELECT toString(toDate(created_at)) AS day, count() AS rated, avg(normalised) AS score FROM ${FEEDBACK_TABLE} FINAL WHERE ${scopeWhere(p, tenantId, window, app)} GROUP BY day ORDER BY day LIMIT ${MAX_ROWS}`
		),
		worst: q(
			(p) => `SELECT trace_id, anyIf(span_id, span_id != '') AS span_id, count() AS rated, avg(normalised) AS score, max(created_at) AS last
FROM ${FEEDBACK_TABLE} FINAL WHERE ${scopeWhere(p, tenantId, window, app)}
GROUP BY trace_id ORDER BY score ASC, rated DESC, last DESC LIMIT ${WORST}`
		),
		byRelease: q(
			(p) => `SELECT service_version AS release, count() AS rated, avg(normalised) AS score FROM ${FEEDBACK_TABLE} FINAL WHERE ${scopeWhere(p, tenantId, window, app)} AND service_version != '' GROUP BY release ORDER BY rated DESC LIMIT ${MAX_ROWS}`
		),
		// A trace's variant of each flag: any span in it that carries shield360.flag.<key>.
		byVariant: q((p) => {
			const prefix = p.add("String", FLAG_PREFIX);
			const since = p.add("Int64", window.start.getTime() - 24 * 3_600_000);
			const until = p.add("Int64", window.end.getTime());
			const feedback = `SELECT trace_id, normalised FROM ${FEEDBACK_TABLE} FINAL WHERE ${scopeWhere(p, tenantId, window, app)}`;
			return `SELECT substring(t.flag_key, length(${prefix}) + 1) AS flag, t.variant AS variant, count() AS rated, avg(f.normalised) AS score
FROM (${feedback}) AS f
INNER JOIN (
	SELECT TraceId, flag_key, any(SpanAttributes[flag_key]) AS variant
	FROM ${tracesTable}
	ARRAY JOIN arrayFilter(k -> startsWith(k, ${prefix}), mapKeys(SpanAttributes)) AS flag_key
	WHERE Timestamp >= fromUnixTimestamp64Milli(${since}) AND Timestamp < fromUnixTimestamp64Milli(${until})
		AND TraceId IN (SELECT trace_id FROM ${FEEDBACK_TABLE} WHERE ${scopeWhere(p, tenantId, window, app)})
	GROUP BY TraceId, flag_key
) AS t ON f.trace_id = t.TraceId
GROUP BY flag, variant ORDER BY flag, variant LIMIT ${MAX_ROWS}`;
		}),
	};
}

export function feedbackWindow(days: number, now = new Date()): Window {
	const d = Math.min(Math.max(Math.round(days) || FEEDBACK_DEFAULT_DAYS, 1), FEEDBACK_MAX_DAYS);
	return { start: new Date(now.getTime() - d * 86_400_000), end: now };
}

export async function feedbackSummary(
	tenantId: string,
	{ days, app }: { days: number; app: string },
	now = new Date(),
	reader: FeedbackReader = liveFeedbackReader
): Promise<FeedbackSummary> {
	if (!isValidTenantId(tenantId)) throw new Error("A feedback read was built without a valid tenant.");
	const window = feedbackWindow(days, now);
	const tracesTable = await reader.tracesTable(tenantId);
	const queries = feedbackQueries(tenantId, window, app, tracesTable);
	const [apps, totals, daily, worst, byRelease, byVariant] = await Promise.all([
		reader.read(tenantId, queries.apps),
		reader.read(tenantId, queries.totals),
		reader.read(tenantId, queries.daily),
		reader.read(tenantId, queries.worst),
		reader.read(tenantId, queries.byRelease),
		// The variant join reads spans; without them the rest still shows.
		reader.read(tenantId, queries.byVariant).catch(() => []),
	]);
	const t = totals[0] || {};
	const rated = num(t.rated);
	return {
		window: { start: window.start.toISOString(), end: window.end.toISOString(), days: Math.round((window.end.getTime() - window.start.getTime()) / 86_400_000) },
		apps: apps.map((r) => ({ app: str(r.app), rated: num(r.rated) })),
		totals: { rated, score: score(t.score, rated), positive: num(t.positive), negative: num(t.negative), comments: num(t.comments), withheld: num(t.withheld) },
		daily: daily.map((r) => ({ day: str(r.day), rated: num(r.rated), score: score(r.score, num(r.rated)) })),
		worst: worst.map((r) => ({ traceId: str(r.trace_id), spanId: str(r.span_id), rated: num(r.rated), score: score(r.score, num(r.rated)), last: isoOf(r.last) })),
		byRelease: byRelease.map((r) => ({ release: str(r.release), rated: num(r.rated), score: score(r.score, num(r.rated)) })),
		byVariant: byVariant.map((r) => ({ flag: str(r.flag), variant: str(r.variant), rated: num(r.rated), score: score(r.score, num(r.rated)) })),
	};
}

const TRACE_ID = /^[0-9a-f]{32}$/;

/** Every rating of one trace, newest first, comments as kept. */
export async function feedbackForTrace(tenantId: string, traceId: string, reader: FeedbackReader = liveFeedbackReader): Promise<TraceFeedback[]> {
	if (!isValidTenantId(tenantId)) throw new Error("A feedback read was built without a valid tenant.");
	const id = traceId.trim().toLowerCase();
	if (!TRACE_ID.test(id)) return [];
	const params = new QueryParams();
	const sql = `SELECT feedback_id, span_id, created_at, score, scale, normalised, comment, comment_withheld, service_version, metadata
FROM ${FEEDBACK_TABLE} FINAL
WHERE database_config_id = ${params.add("String", tenantId)} AND trace_id = ${params.add("String", id)}
ORDER BY created_at DESC LIMIT ${MAX_ROWS}`;
	const rows = await reader.read(tenantId, { sql, params: params.values });
	return rows.map((r) => ({
		feedbackId: str(r.feedback_id),
		spanId: str(r.span_id),
		createdAt: isoOf(r.created_at),
		score: num(r.score),
		scale: str(r.scale),
		normalised: num(r.normalised),
		comment: str(r.comment),
		commentWithheld: num(r.comment_withheld) === 1,
		release: str(r.service_version),
		metadata: r.metadata && typeof r.metadata === "object" ? (r.metadata as Record<string, string>) : {},
	}));
}

/** The first span of each trace, for links to traces whose feedback named no span. */
export async function rootSpans(tenantId: string, traceIds: string[], since: Date, reader: FeedbackReader = liveFeedbackReader): Promise<Map<string, string>> {
	const ids = traceIds.filter((id) => TRACE_ID.test(id)).slice(0, WORST);
	if (!ids.length) return new Map();
	const table = await reader.tracesTable(tenantId);
	const params = new QueryParams();
	const sql = `SELECT TraceId AS trace_id, argMin(SpanId, Timestamp) AS span_id FROM ${table}
WHERE TraceId IN ${params.add("Array(String)", ids)} AND Timestamp >= fromUnixTimestamp64Milli(${params.add("Int64", since.getTime() - 24 * 3_600_000)})
GROUP BY trace_id`;
	const rows = await reader.read(tenantId, { sql, params: params.values }).catch(() => []);
	return new Map(rows.map((r) => [str(r.trace_id), str(r.span_id)]));
}
