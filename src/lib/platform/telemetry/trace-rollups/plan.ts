// SHIELD: when a trace read can use the rollups or the index, and the SQL that
// does.
//
// Two questions, both answered conservatively — any doubt and the caller reads
// otel_traces exactly as before:
//
// 1. Can the filter be stated over the stored dimensions? `dimensionWhere`
//    mirrors getFilterWhereCondition (helpers/server/platform.ts) branch by
//    branch, over the columns the views fill with the same expressions. A
//    selection it does not know (max cost, generation health, agent loop,
//    version scope, an arbitrary attribute) makes the answer "no".
//
// 2. Is the window long enough to be worth it, and held completely? Short
//    windows (ROLLUP_MIN_WINDOW_HOURS or less) read otel_traces: it is fast
//    there and has every attribute. A longer window is cut into
//
//        [start, first whole hour)        otel_traces
//        whole hours before first day     hourly rollup
//        whole UTC days (daily built)     daily rollup
//        whole hours after last day       hourly rollup
//        [last whole hour, end]           otel_traces
//
//    so the edges are exact to the span, and every part reads the cheapest
//    table that holds it completely (coverage.ts). The parts are partial
//    aggregates — sums, counts, t-digest states — combined in one outer query,
//    so a count, sum or average is the same number otel_traces gives (floating
//    point sums may differ in the last digits); percentiles are t-digest
//    estimates, as raw `quantile` is a sampled one.

import { getTraceMappingKeyFullPath, getTraceMappingKeyFullPaths } from "@/helpers/server/trace";
import { isSafeColumnExpression } from "@/helpers/server/platform";
import { hasAgentLoopFilter } from "@/lib/platform/agent-loop/classify";
import { parseGenerationHealthChips } from "@/lib/platform/generation-health/classify";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import type { FilterWhereConditionType } from "@/types/platform";
import { DAY_SECONDS, HOUR_SECONDS, rangeCovered, type RollupCoverage, type TargetCoverage } from "./coverage";
import {
	DURATION,
	DURATION_QUANTILE_LEVELS,
	ERROR_STATUS_CODES,
	finiteFloat,
	ROLLUP_DAILY_TABLE,
	ROLLUP_HOURLY_TABLE,
	TRACE_INDEX_TABLE,
} from "./schema";
import { siblingTableFor } from "../table-ref";

/**
 * Windows up to this long read otel_traces; longer ones may use rollups.
 *
 * Was 48. A busy tenant writes about ten million spans a day, and a one-day
 * cost read over otel_traces took 15 s alone and hit the 30 s cap when the
 * Costs page fired seven at once; the rollups answer it exactly (raw edges)
 * in well under a second.
 */
export const ROLLUP_MIN_WINDOW_HOURS = 3;

const DEFAULT_STATUS = ["STATUS_CODE_OK", "STATUS_CODE_UNSET", "Ok", "Unset"];

const quote = (value: unknown) => `'${escapeClickHouseString(String(value))}'`;
const quoteList = (values: unknown[]) => values.map(quote).join(", ");

/** Span attribute keys the dimensions hold, by the attribute's name. */
const SPAN_ATTRIBUTE_COLUMNS: Record<string, string> = {
	"gen_ai.request.model": "model",
	"gen_ai.operation.name": "operation",
	"gen_ai.provider.name": "provider_name",
	"gen_ai.system": "provider_system",
	"db.system": "db_system",
	"coding_agent.client": "coding_agent_client",
	"gen_ai.environment": "span_environment",
	"gen_ai.application_name": "application_name",
};
const RESOURCE_ATTRIBUTE_COLUMNS: Record<string, string> = {
	"deployment.environment": "environment",
	"service.name": "resource_service_name",
};
const FIELD_COLUMNS = new Set(["ServiceName", "SpanName", "StatusCode"]);

/** notEmpty()/notOrEmpty() keys the dimensions can answer. */
const NOT_EMPTY_COLUMNS: Record<string, string> = {
	"SpanAttributes['gen_ai.usage.cost']": "has_cost = 1",
	ServiceName: "notEmpty(ServiceName)",
	SpanName: "notEmpty(SpanName)",
	"ResourceAttributes['service.name']": "notEmpty(resource_service_name)",
	"ResourceAttributes['deployment.environment']": "notEmpty(environment)",
	"SpanAttributes['gen_ai.application_name']": "notEmpty(application_name)",
	"SpanAttributes['gen_ai.request.model']": "notEmpty(model)",
	"SpanAttributes['gen_ai.operation.name']": "notEmpty(operation)",
	"SpanAttributes['gen_ai.provider.name']": "notEmpty(provider_name)",
	"SpanAttributes['gen_ai.system']": "notEmpty(provider_system)",
};

/** selectedConfig keys translated below; any other non-empty key is refused. */
const KNOWN_SELECTION = new Set([
	"models",
	"providers",
	"traceTypes",
	"maxCost",
	"applicationNames",
	"serviceNames",
	"services",
	"spanNames",
	"environments",
	"generationHealth",
	"agentLoop",
	"customFilters",
	"versionFilter",
]);

function isEmpty(value: unknown): boolean {
	if (value === undefined || value === null || value === "" || value === false || value === 0) return true;
	if (Array.isArray(value)) return value.length === 0;
	if (typeof value === "object") return Object.keys(value as object).length === 0;
	return false;
}

function spanAttributeColumn(path: string): string | null {
	return SPAN_ATTRIBUTE_COLUMNS[path] ?? null;
}

/**
 * The filter of `getFilterWhereCondition(filter, true)` without its time
 * window, over the dimension columns; null when it cannot be.
 */
export function dimensionWhere(filter: FilterWhereConditionType & Record<string, any>): string | null {
	const where: string[] = [];
	const selected = (filter.selectedConfig || {}) as Record<string, any>;

	for (const [key, value] of Object.entries(selected)) {
		if (!KNOWN_SELECTION.has(key) && !isEmpty(value)) return null;
	}

	if (selected.models?.length) {
		const column = spanAttributeColumn(String(getTraceMappingKeyFullPath("model")));
		if (!column) return null;
		where.push(`${column} IN (${quoteList(selected.models)})`);
	}

	if (selected.providers?.length) {
		const paths = [
			...(getTraceMappingKeyFullPaths("provider") as string[]),
			getTraceMappingKeyFullPath("system") as string,
			"coding_agent.client",
		];
		const columns = paths.map((path) => spanAttributeColumn(String(path)));
		if (columns.some((c) => !c)) return null;
		const list = quoteList(selected.providers);
		where.push(`(${columns.map((c) => `${c} IN (${list})`).join(" OR ")})`);
	}

	if (selected.traceTypes?.length) {
		const column = spanAttributeColumn(String(getTraceMappingKeyFullPath("type")));
		if (!column) return null;
		where.push(`${column} IN (${quoteList(selected.traceTypes)})`);
	}

	// A cost ceiling is a range over a value the rollups only sum.
	if (selected.maxCost && Number.isFinite(Number(selected.maxCost))) return null;

	for (const key of ["applicationNames", "serviceNames", "services"]) {
		if (selected[key]?.length) where.push(`ServiceName IN (${quoteList(selected[key])})`);
	}

	if (selected.spanNames?.length) where.push(`SpanName IN (${quoteList(selected.spanNames)})`);

	if (selected.environments?.length) {
		const list = quoteList(selected.environments);
		where.push(`(environment IN (${list}) OR span_environment IN (${list}))`);
	}

	if (parseGenerationHealthChips(selected.generationHealth).length) return null;
	if (hasAgentLoopFilter(selected.agentLoop)) return null;

	if (selected.customFilters?.length) {
		for (const custom of selected.customFilters as { attributeType?: string; key?: string; value?: unknown }[]) {
			const { attributeType, key, value } = custom || {};
			if (!key || !value) continue;
			let column: string | null = null;
			if (attributeType === "SpanAttributes") column = spanAttributeColumn(String(key));
			else if (attributeType === "ResourceAttributes") column = RESOURCE_ATTRIBUTE_COLUMNS[String(key)] ?? null;
			else if (attributeType === "Field") {
				const field = String(key).replace(/[^A-Za-z0-9_.]/g, "");
				if (!field) continue;
				column = FIELD_COLUMNS.has(field) ? field : null;
			} else continue;
			if (!column) return null;
			where.push(`${column} = ${quote(value)}`);
		}
	}

	if (selected.versionFilter) return null;

	if (Array.isArray(filter.notOrEmpty) && filter.notOrEmpty.length > 0) {
		const keys = filter.notOrEmpty.map((entry: { key?: unknown }) => entry?.key).filter(isSafeColumnExpression);
		if (keys.length) {
			const parts = keys.map((key: string) => NOT_EMPTY_COLUMNS[key]);
			if (parts.some((p: string | undefined) => !p)) return null;
			where.push(`( ${parts.join(" OR ")} )`);
		}
	}
	if (Array.isArray(filter.notEmpty) && filter.notEmpty.length > 0) {
		for (const key of filter.notEmpty.map((entry: { key?: unknown }) => entry?.key).filter(isSafeColumnExpression)) {
			const part = NOT_EMPTY_COLUMNS[key as string];
			if (!part) return null;
			where.push(part);
		}
	}

	const statusCode: unknown = filter.statusCode === undefined ? DEFAULT_STATUS : filter.statusCode;
	if (!Array.isArray(statusCode)) return null;
	where.push(`StatusCode IN (${quoteList(statusCode)})`);

	if (filter.operationType) {
		if (filter.operationType === "vectordb") {
			where.push(`operation = 'vectordb'`);
		} else {
			where.push(`operation != 'vectordb'`);
			where.push("is_coding_agent = 0");
		}
	}

	return where.join(" AND ");
}

// ---------------------------------------------------------------------------
// Windows

export type Segment = {
	source: "raw" | "hourly" | "daily";
	/** Epoch seconds; null leaves the window's own bound. */
	from: number | null;
	to: number | null;
};

function epochSeconds(value: unknown): number | null {
	if (value === undefined || value === null || value === "") return null;
	const ms = (value instanceof Date ? value : new Date(String(value))).getTime();
	return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function windowSeconds(timeLimit: { start?: unknown; end?: unknown } | undefined): { start: number; end: number } | null {
	const start = epochSeconds(timeLimit?.start);
	const end = epochSeconds(timeLimit?.end);
	if (start === null || end === null || end <= start) return null;
	return { start, end };
}

/** Whether a window is long enough to read from rollups at all. */
export function isLongWindow(timeLimit: { start?: unknown; end?: unknown } | undefined): boolean {
	const window = windowSeconds(timeLimit);
	return !!window && window.end - window.start > ROLLUP_MIN_WINDOW_HOURS * HOUR_SECONDS;
}

/**
 * The parts of a window, or null when the rollups do not hold its whole hours.
 * `daily` allows the daily table for whole UTC days (only when buckets, if
 * any, are whole UTC days or longer).
 */
export function planSegments(opts: {
	start: number;
	end: number;
	hourly: TargetCoverage;
	dailyThrough: number | null;
	daily: boolean;
}): Segment[] | null {
	const { start, end } = opts;
	const firstHour = Math.ceil(start / HOUR_SECONDS) * HOUR_SECONDS;
	const lastHour = Math.floor(end / HOUR_SECONDS) * HOUR_SECONDS;
	if (lastHour <= firstHour) return null;
	if (!rangeCovered(opts.hourly, firstHour, lastHour)) return null;

	const segments: Segment[] = [];
	if (start < firstHour) segments.push({ source: "raw", from: null, to: firstHour });
	const firstDay = Math.ceil(firstHour / DAY_SECONDS) * DAY_SECONDS;
	const lastDay = Math.min(Math.floor(lastHour / DAY_SECONDS) * DAY_SECONDS, opts.dailyThrough ?? 0);
	if (opts.daily && opts.dailyThrough !== null && lastDay > firstDay) {
		if (firstDay > firstHour) segments.push({ source: "hourly", from: firstHour, to: firstDay });
		segments.push({ source: "daily", from: firstDay, to: lastDay });
		if (lastHour > lastDay) segments.push({ source: "hourly", from: lastDay, to: lastHour });
	} else {
		segments.push({ source: "hourly", from: firstHour, to: lastHour });
	}
	segments.push({ source: "raw", from: lastHour, to: null });
	return segments;
}

/** Whether `zone` is a whole number of hours from UTC across the window. */
export function zoneOnWholeHours(zone: string, start: number, end: number): boolean {
	if (!zone || zone === "UTC" || zone === "Etc/UTC") return true;
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
	} catch {
		return false;
	}
	const step = Math.max(DAY_SECONDS, Math.floor((end - start) / 64));
	for (let t = start; t <= end + step; t += step) {
		const at = Math.min(t, end);
		const name = format.formatToParts(new Date(at * 1000)).find((p) => p.type === "timeZoneName")?.value || "";
		const match = /GMT(?:[+-](\d{1,2})(?::(\d{2}))?)?$/.exec(name);
		if (!match) return false;
		if (match[2] && match[2] !== "00") return false;
		if (at === end) break;
	}
	return true;
}

// ---------------------------------------------------------------------------
// SQL

export type SegmentContext = {
	source: Segment["source"];
	/** The segment's time column as a DateTime. */
	time: string;
};

export type HybridKey = { name: string; expr: (ctx: SegmentContext) => string };
export type HybridPartial = { name: string; expr: (ctx: SegmentContext) => string };

const LEVELS = DURATION_QUANTILE_LEVELS.join(", ");
// The raw edges compute exactly what the views store (schema.ts MEASURES).
const COST = finiteFloat("SpanAttributes['gen_ai.usage.cost']");

/** Partial aggregates every part can produce, by the column a rollup keeps. */
export const PARTIALS = {
	count: { raw: "count()", rollup: "sum(span_count)" },
	errors: {
		raw: `countIf(StatusCode IN (${ERROR_STATUS_CODES.map((s) => `'${s}'`).join(", ")}))`,
		rollup: "sum(error_count)",
	},
	durationSum: { raw: `sum(${DURATION})`, rollup: "sum(duration_sum)" },
	durationMin: { raw: `min(${DURATION})`, rollup: "min(duration_min)" },
	durationMax: { raw: `max(${DURATION})`, rollup: "max(duration_max)" },
	durationQuantiles: {
		raw: `quantilesTDigestState(${LEVELS})(${DURATION})`,
		rollup: `quantilesTDigestMergeState(${LEVELS})(duration_quantiles)`,
	},
	costSum: { raw: `sum(${COST})`, rollup: "sum(cost_sum)" },
	costMax: { raw: `max(${COST})`, rollup: "max(cost_max)" },
	tokensTotal: { raw: "sum(toInt64OrZero(SpanAttributes['gen_ai.usage.total_tokens']))", rollup: "sum(tokens_total)" },
	tokensTotalFloat: { raw: `sum(${finiteFloat("SpanAttributes['gen_ai.usage.total_tokens']")})`, rollup: "sum(tokens_total_f)" },
	// SHIELD: app cost's tokens — input plus output, as the views store them.
	tokensInOut: {
		raw: "sum(toInt64OrZero(SpanAttributes['gen_ai.usage.input_tokens']) + toInt64OrZero(SpanAttributes['gen_ai.usage.output_tokens']))",
		rollup: "sum(tokens_input) + sum(tokens_output)",
	},
	firstSeen: { raw: "toUInt32(toUnixTimestamp(min(Timestamp)))", rollup: "" },
} as const;
export type PartialName = keyof typeof PARTIALS;

/** The final expression over a partial, as the outer query combines them. */
export function combine(name: PartialName): string {
	const column = `p_${name}`;
	if (name === "durationMin" || name === "firstSeen") return `min(${column})`;
	if (name === "durationMax" || name === "costMax") return `max(${column})`;
	if (name === "durationQuantiles") return `quantilesTDigestMerge(${LEVELS})(${column})`;
	return `sum(${column})`;
}

/** Index of a level in the stored percentiles, for `[i]` (1-based) on the merged array. */
export function quantileIndex(level: number): number | null {
	const i = (DURATION_QUANTILE_LEVELS as readonly number[]).indexOf(level);
	return i === -1 ? null : i + 1;
}

function partialExpr(name: PartialName, ctx: SegmentContext): string {
	if (name === "firstSeen") {
		return ctx.source === "raw" ? PARTIALS.firstSeen.raw : `toUInt32(toUnixTimestamp(min(${ctx.time})))`;
	}
	return ctx.source === "raw" ? PARTIALS[name].raw : PARTIALS[name].rollup;
}

export type RollupTables = { traces: string; hourly: string; daily: string; index: string };

/** The rollup tables beside a traces table; null for a table the views do not watch. */
export function rollupTablesFor(tracesTable: string): RollupTables | null {
	const bare = tracesTable.slice(tracesTable.lastIndexOf(".") + 1).replace(/`/g, "");
	if (bare !== OTEL_TABLES.traces) return null;
	return {
		traces: tracesTable,
		hourly: siblingTableFor(tracesTable, ROLLUP_HOURLY_TABLE),
		daily: siblingTableFor(tracesTable, ROLLUP_DAILY_TABLE),
		index: siblingTableFor(tracesTable, TRACE_INDEX_TABLE),
	};
}

const sec = (value: number) => Math.floor(value);

function segmentSql(opts: {
	segment: Segment;
	tables: RollupTables;
	rawWhere: string;
	dimsWhere: string;
	keys: HybridKey[];
	partials: PartialName[];
}): string {
	const { segment } = opts;
	const ctx: SegmentContext =
		segment.source === "raw"
			? { source: "raw", time: "Timestamp" }
			: segment.source === "hourly"
				? { source: "hourly", time: "hour" }
				: { source: "daily", time: "toDateTime(day, 'UTC')" };
	const where: string[] = [];
	let table: string;
	if (segment.source === "raw") {
		table = opts.tables.traces;
		where.push(`(${opts.rawWhere})`);
		if (segment.from !== null) where.push(`Timestamp >= toDateTime(${sec(segment.from)})`);
		if (segment.to !== null) where.push(`Timestamp < toDateTime(${sec(segment.to)})`);
	} else if (segment.source === "hourly") {
		table = opts.tables.hourly;
		where.push(`hour >= toDateTime(${sec(segment.from!)}, 'UTC')`, `hour < toDateTime(${sec(segment.to!)}, 'UTC')`);
		if (opts.dimsWhere) where.push(`(${opts.dimsWhere})`);
	} else {
		table = opts.tables.daily;
		where.push(
			`day >= toDate(toDateTime(${sec(segment.from!)}, 'UTC'))`,
			`day < toDate(toDateTime(${sec(segment.to!)}, 'UTC'))`
		);
		if (opts.dimsWhere) where.push(`(${opts.dimsWhere})`);
	}
	const selects = [
		...opts.keys.map((key) => `${key.expr(ctx)} AS k_${key.name}`),
		...opts.partials.map((name) => `${partialExpr(name, ctx)} AS p_${name}`),
		`${partialExpr("count", ctx)} AS p__rows`,
	];
	const groupBy = opts.keys.length ? `GROUP BY ${opts.keys.map((key) => `k_${key.name}`).join(", ")}` : "";
	return `SELECT ${selects.join(", ")} FROM ${table} WHERE ${where.join(" AND ")} ${groupBy} HAVING p__rows > 0`;
}

/**
 * One query over the parts: each part's partial aggregates, combined. `select`
 * names the outer columns, over `k_<key>` and the combined `p_<partial>`s
 * (use `combine`). `outer` is anything after GROUP BY: ORDER BY, LIMIT.
 */
export function hybridSql(opts: {
	tables: RollupTables;
	segments: Segment[];
	rawWhere: string;
	dimsWhere: string;
	keys: HybridKey[];
	partials: PartialName[];
	select: string[];
	outer?: string;
}): string {
	const parts = opts.segments.map((segment) =>
		segmentSql({
			segment,
			tables: opts.tables,
			rawWhere: opts.rawWhere,
			dimsWhere: opts.dimsWhere,
			keys: opts.keys,
			partials: opts.partials,
		})
	);
	const groupBy = opts.keys.length ? `GROUP BY ${opts.keys.map((key) => `k_${key.name}`).join(", ")}` : "";
	return `SELECT ${opts.select.join(", ")} FROM (
${parts.join("\nUNION ALL\n")}
) ${groupBy} ${opts.outer || ""}`;
}

/** Everything a rollup read needs, or null when it must read otel_traces. */
export type RollupPlan = {
	tables: RollupTables;
	segments: Segment[];
	dimsWhere: string;
};

/**
 * Decide for one read. `daily` is whether its buckets (if any) allow the daily
 * table; `bucketZone` is the zone its buckets are cut in, if any.
 */
export function planRollupRead(opts: {
	filter: FilterWhereConditionType & Record<string, any>;
	tracesTable: string;
	coverage: RollupCoverage;
	daily: boolean;
	bucketZone?: string;
}): RollupPlan | null {
	const tables = rollupTablesFor(opts.tracesTable);
	if (!tables) return null;
	if (!isLongWindow(opts.filter.timeLimit)) return null;
	const window = windowSeconds(opts.filter.timeLimit);
	if (!window) return null;
	if (opts.bucketZone && !zoneOnWholeHours(opts.bucketZone, window.start, window.end)) return null;
	const dimsWhere = dimensionWhere(opts.filter);
	if (dimsWhere === null) return null;
	const utcBuckets = !opts.bucketZone || opts.bucketZone === "UTC" || opts.bucketZone === "Etc/UTC";
	const segments = planSegments({
		start: window.start,
		end: window.end,
		hourly: opts.coverage.hourly,
		dailyThrough: opts.coverage.dailyThrough,
		daily: opts.daily && utcBuckets,
	});
	if (!segments) return null;
	return { tables, segments, dimsWhere };
}
