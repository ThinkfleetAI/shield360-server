import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { conditionSql } from "@/lib/platform/rule-engine/operators";
import { dimensionSql, fieldSql, type SignalDefinition } from "./signals";
import {
	LIMITS,
	type Aggregation,
	type BaselineDefinition,
	type Dimension,
	type Filter,
	type FirstSeenDefinition,
	type AbsenceDefinition,
	type ThresholdDefinition,
} from "./types";

// SHIELD: detection queries, built without running them.
//
// Every builder here is pure, so the rules it keeps are tested on their own:
//
// - a collector table is always read with its tenant's predicate (and the
//   reader refuses a query without it); a trace table is read on the
//   tenant's own connection;
// - every value reaches SQL escaped or parsed as a number, and every column
//   and expression is one the catalogue wrote;
// - every query is bounded: a time range on the table's own time column, and
//   a LIMIT.
//
// Times go in and come out as epoch milliseconds, so no time zone or format
// is ever interpreted on the way.

export type PriceRow = { model: string; input: number; output: number; cacheRead: number; cacheWrite: number };

export type QueryContext = {
	tenantId: string;
	/** Per-model prices for the usage signal's cost_usd, from the tenant's price table. */
	prices?: PriceRow[];
};

const MAX_PRICED_MODELS = 300;

const ms = (date: Date) => {
	const t = date.getTime();
	if (!Number.isFinite(t)) throw new Error("A detection query was given an invalid time.");
	return Math.floor(t);
};
const at = (date: Date) => `fromUnixTimestamp64Milli(toInt64(${ms(date)}), 'UTC')`;
const timeOf = (signal: SignalDefinition) => `toDateTime64(${signal.timeColumn}, 3)`;
const msOf = (expr: string) => `toUnixTimestamp64Milli(toDateTime64(${expr}, 3))`;
const float = (n: number) => (Number.isFinite(n) ? n : 0).toFixed(9);

function clickhouseOnly(signal: SignalDefinition) {
	if (signal.backend !== "clickhouse" || !signal.table || !signal.timeColumn) {
		throw new Error("A detection query was built for a signal that is not read from ClickHouse.");
	}
}

/** The tenant's predicate where the table is shared; none where the connection is the tenant's own. */
export function tenantWhere(signal: SignalDefinition, tenantId: string): string[] {
	if (!isValidTenantId(tenantId)) throw new Error("A detection query was built without a valid tenant.");
	return signal.tenancy === "column" ? [tenantPredicate(tenantId)] : [];
}

export function filtersSql(signal: SignalDefinition, filters: Filter[]): string[] {
	return filters.map((f) => {
		const field = signal.fields[f.field];
		if (!field) throw new Error("A detection filter named a field its signal does not have.");
		return `(${conditionSql(fieldSql(signal, f.field), field.type, f.operator, f.value)})`;
	});
}

function dim(signal: SignalDefinition, dimension: Dimension): string {
	const sql = dimensionSql(signal, dimension);
	if (!sql) throw new Error("A detection grouped by a dimension its signal does not have.");
	return sql;
}

/** The usage signal's estimated list-price cost, per row, from the tenant's prices. */
export function costSql(prices: PriceRow[] = []): string {
	const priced = prices.filter((p) => p.model).slice(0, MAX_PRICED_MODELS);
	if (!priced.length) return "toFloat64(0)";
	const models = `[${priced.map((p) => `'${esc(p.model)}'`).join(", ")}]`;
	const rate = (pick: (p: PriceRow) => number) => `transform(model, ${models}, [${priced.map((p) => float(pick(p))).join(", ")}], toFloat64(0))`;
	return `((toFloat64(input_tokens) * ${rate((p) => p.input)} + toFloat64(output_tokens) * ${rate((p) => p.output)} + toFloat64(cache_read_tokens) * ${rate((p) => p.cacheRead)} + toFloat64(cache_write_tokens) * ${rate((p) => p.cacheWrite)}) / 1000000)`;
}

export function measureSql(signal: SignalDefinition, measure: string, ctx: QueryContext): string {
	if (!Object.prototype.hasOwnProperty.call(signal.measures, measure)) throw new Error("A detection summed a measure its signal does not have.");
	if (signal.key === "usage" && measure === "cost_usd") return costSql(ctx.prices);
	return signal.measures[measure];
}

export function aggregateSql(signal: SignalDefinition, aggregate: Aggregation, windowMinutes: number, ctx: QueryContext): string {
	switch (aggregate.fn) {
		case "count":
			return "toFloat64(count())";
		case "rate":
			return `toFloat64(count()) / ${Math.max(1, windowMinutes)}`;
		case "sum":
			return `toFloat64(sum(${measureSql(signal, aggregate.measure || "", ctx)}))`;
		case "distinct":
			return `toFloat64(uniqExact(${dim(signal, aggregate.dimension as Dimension)}))`;
		// SHIELD: security per app — a mean (an error rate over a 0/1 measure, a cost per call) and a 95th percentile.
		case "avg":
			return `toFloat64(avg(${measureSql(signal, aggregate.measure || "", ctx)}))`;
		case "p95":
			return `toFloat64(quantile(0.95)(${measureSql(signal, aggregate.measure || "", ctx)}))`;
	}
}

function where(signal: SignalDefinition, ctx: QueryContext, start: Date, end: Date, filters: Filter[]): string {
	return [
		...tenantWhere(signal, ctx.tenantId),
		`${signal.timeColumn} >= ${at(start)}`,
		`${signal.timeColumn} < ${at(end)}`,
		...(signal.baseWhere ? [signal.baseWhere] : []),
		...filtersSql(signal, filters),
	].join("\n\t\tAND ");
}

const from = (signal: SignalDefinition) => `${signal.table}${signal.final ? " FINAL" : ""}`;

export type BucketPlan = {
	end: Date;
	windowMinutes: number;
	/** Buckets read, newest (0) first: the evaluated ones and their history. */
	totalBuckets: number;
	/** With seasonality, only every `stride`th bucket is history; read only those (when one bucket is evaluated). */
	stride?: number;
	evalBuckets: number;
};

/**
 * Threshold and baseline: the aggregate per group per window-long bucket,
 * counting back from `end`. Bucket 0 is the window that ends at `end`.
 */
export function bucketQuery(def: ThresholdDefinition | BaselineDefinition, signal: SignalDefinition, ctx: QueryContext, plan: BucketPlan): string {
	clickhouseOnly(signal);
	const windowMs = plan.windowMinutes * 60_000;
	const start = new Date(ms(plan.end) - plan.totalBuckets * windowMs);
	const group = def.groupBy ? dim(signal, def.groupBy) : "''";
	const t = timeOf(signal);
	const having = [
		...(def.groupBy ? ["g != ''"] : []),
		...(plan.stride && plan.stride > 1 && plan.evalBuckets === 1 ? [`b % ${Math.floor(plan.stride)} = 0`] : []),
	];
	return `
		SELECT ${group} AS g,
			intDiv(${ms(plan.end)} - ${msOf(t)} - 1, ${windowMs}) AS b,
			${aggregateSql(signal, def.aggregate, plan.windowMinutes, ctx)} AS v,
			count() AS n,
			min(${msOf(t)}) AS first_ms,
			max(${msOf(t)}) AS last_ms
		FROM ${from(signal)}
		WHERE ${where(signal, ctx, start, plan.end, def.filters)}
		GROUP BY g, b${having.length ? `\n\t\tHAVING ${having.join(" AND ")}` : ""}
		ORDER BY b ASC, v DESC
		LIMIT ${LIMITS.maxBucketRows}`;
}

/** First seen: values (per group) whose first appearance in the lookback falls in the window. */
export function firstSeenQuery(def: FirstSeenDefinition, signal: SignalDefinition, ctx: QueryContext, windowStart: Date, end: Date): string {
	clickhouseOnly(signal);
	const lookbackStart = new Date(ms(windowStart) - def.lookbackDays * 86_400_000);
	const group = def.groupBy ? dim(signal, def.groupBy) : "''";
	const t = timeOf(signal);
	return `
		SELECT ${group} AS g,
			${dim(signal, def.field)} AS val,
			min(${msOf(t)}) AS first_ms,
			max(${msOf(t)}) AS last_ms,
			count() AS n
		FROM ${from(signal)}
		WHERE ${where(signal, ctx, lookbackStart, end, def.filters)}
		GROUP BY g, val
		HAVING val != ''${def.groupBy ? " AND g != ''" : ""} AND first_ms >= ${ms(windowStart)}
		ORDER BY first_ms ASC
		LIMIT ${LIMITS.maxGroups + 1}`;
}

/** Absence: groups that reported between `activeStart` and the silent period, and not since. */
export function absenceQuery(def: AbsenceDefinition, signal: SignalDefinition, ctx: QueryContext, activeStart: Date, end: Date): string {
	clickhouseOnly(signal);
	const silentStart = ms(end) - def.silentMinutes * 60_000;
	const group = def.groupBy ? dim(signal, def.groupBy) : "''";
	const t = timeOf(signal);
	return `
		SELECT ${group} AS g,
			min(${msOf(t)}) AS first_ms,
			max(${msOf(t)}) AS last_ms,
			count() AS n
		FROM ${from(signal)}
		WHERE ${where(signal, ctx, activeStart, end, def.filters)}
		GROUP BY g
		HAVING ${def.groupBy ? "g != '' AND " : ""}last_ms < ${silentStart}
		ORDER BY last_ms ASC
		LIMIT ${LIMITS.maxGroups + 1}`;
}

/** One step of a sequence: who did it, and when, oldest first. */
export function eventsQuery(signal: SignalDefinition, subject: Dimension, filters: Filter[], ctx: QueryContext, start: Date, end: Date): string {
	clickhouseOnly(signal);
	const t = timeOf(signal);
	return `
		SELECT ${dim(signal, subject)} AS s, ${msOf(t)} AS at_ms
		FROM ${from(signal)}
		WHERE ${where(signal, ctx, start, end, filters)}
			AND ${dim(signal, subject)} != ''
		ORDER BY at_ms ASC
		LIMIT ${LIMITS.maxEventRows}`;
}

/** The models used in a range, to price the usage signal's cost. */
export function usedModelsQuery(signal: SignalDefinition, ctx: QueryContext, start: Date, end: Date): string {
	clickhouseOnly(signal);
	return `
		SELECT DISTINCT model
		FROM ${from(signal)}
		WHERE ${where(signal, ctx, start, end, [])} AND model != ''
		LIMIT ${MAX_PRICED_MODELS}`;
}

/** SHIELD: detections from logs — the server-side bounds of a signal's read, for a table as large as logs. */
export function readSettings(limits: NonNullable<SignalDefinition["readLimits"]>) {
	return { max_rows_to_read: String(limits.maxRowsToRead), read_overflow_mode: "throw", max_execution_time: limits.maxExecutionSeconds } as const;
}

export type SequenceAnchor = { s: string; at_ms: number };

/**
 * SHIELD: detections from logs — a sequence that needs several B after each
 * A: for every anchor (a subject and when its A happened), how many B the
 * same subject had from the A to `withinMinutes` after it, inside the window.
 * Counted in the query, per anchor, so another subject's events never use up
 * a row limit, and only the anchors' own subjects are read. Anchor subjects
 * come from telemetry and reach SQL escaped; their times as integers.
 */
export function followersQuery(signal: SignalDefinition, subject: Dimension, filters: Filter[], ctx: QueryContext, anchors: SequenceAnchor[], withinMinutes: number, windowStart: Date, end: Date): string {
	clickhouseOnly(signal);
	const list = anchors.slice(0, LIMITS.maxSequenceAnchors);
	if (!list.length) throw new Error("A detection sequence was read without anchors.");
	const withinMs = Math.max(0, Math.floor(withinMinutes)) * 60_000;
	const times = list.map((a) => {
		const n = Math.floor(Number(a.at_ms));
		if (!Number.isFinite(n)) throw new Error("A detection sequence anchor has an invalid time.");
		return n;
	});
	const start = new Date(Math.max(ms(windowStart), Math.min(...times)));
	const stop = new Date(Math.min(ms(end), Math.max(...times) + withinMs + 1));
	const subjects = list.map((a) => `'${esc(String(a.s ?? ""))}'`);
	const s = dim(signal, subject);
	const t = msOf(timeOf(signal));
	return `
		SELECT anchor.1 AS s, anchor.2 AS a_ms, count() AS n, max(${t}) AS last_ms
		FROM ${from(signal)}
		ARRAY JOIN arrayZip([${subjects.join(", ")}], [${times.map((n) => `toInt64(${n})`).join(", ")}]) AS anchor
		WHERE ${where(signal, ctx, start, stop, filters)}
			AND ${s} IN (${Array.from(new Set(subjects)).join(", ")})
			AND ${s} = anchor.1
			AND ${t} >= anchor.2
			AND ${t} <= anchor.2 + ${withinMs}
		GROUP BY s, a_ms
		LIMIT ${LIMITS.maxSequenceAnchors}`;
}

/**
 * SHIELD: threat intel — the distinct values of one dimension in a range,
 * busiest first, for matching against indicators in memory
 * (lib/security/threat-intel/observe.ts). Bounded by the range and `limit`.
 */
export function distinctValuesQuery(
	signal: SignalDefinition,
	dimension: Dimension,
	ctx: QueryContext,
	start: Date,
	end: Date,
	limit: number,
	// SHIELD: threat intel outcome-first — optionally, per value, one agent and one machine that reached it
	// (any non-empty one, as agent / machine) and how many of its events a policy blocked (as blocked).
	context?: { agent?: boolean; machine?: boolean; blockedField?: string }
): string {
	clickhouseOnly(signal);
	const t = timeOf(signal);
	const v = dim(signal, dimension);
	const extra: string[] = [];
	for (const key of ["agent", "machine"] as const) {
		const sql = context?.[key] ? dimensionSql(signal, key) : undefined;
		if (sql) extra.push(`anyIf(${sql}, ${sql} != '') AS ${key}`);
	}
	const blocked = context?.blockedField && signal.fields[context.blockedField] ? fieldSql(signal, context.blockedField) : null;
	if (blocked) extra.push(`countIf(lower(${blocked}) IN ('deny', 'denied', 'block', 'blocked')) AS blocked`);
	return `
		SELECT ${v} AS val, count() AS n, max(${msOf(t)}) AS last_ms${extra.map((e) => `, ${e}`).join("")}
		FROM ${from(signal)}
		WHERE ${where(signal, ctx, start, end, [])}
			AND ${v} != ''
		GROUP BY val
		ORDER BY n DESC
		LIMIT ${Math.max(1, Math.min(10_000, Math.floor(limit)))}`;
}
