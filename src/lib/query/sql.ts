import getMessage from "@/constants/messages";
import { QueryError } from "@/lib/query/errors";
import type { Matcher } from "@/lib/query/promql/ast";
import { OTEL_METRICS, type ResolvedSource, type StaticSource, type TimeType } from "@/lib/query/sources";

// SHIELD: query engine — one selector's read, as parameterised ClickHouse SQL.
//
// ClickHouse does the heavy part: it filters the rows a selector names, and
// reduces them to a few statistics per series (or per group, when a `sum by`
// can be pushed down) per time bucket. The PromQL itself is then evaluated
// over that small matrix in TypeScript (evaluate.ts), where every function's
// meaning is exact and tested.
//
// Buckets: bucket b covers (origin + b*g, origin + (b+1)*g] in epoch ms, the
// grid every window the query needs falls on (plan.ts chooses g).
//
// Every value a request carries — label values, regexes, OTel metric and
// attribute names, the tenant, the pseudonym key — is a bound parameter.
// Fixed SQL comes only from the source registry.

export type Reveal = { person: boolean; address: boolean };

export type FetchPlan = {
	source: ResolvedSource;
	matchers: Matcher[];
	/** Labels to group by in SQL (a pushed-down sum); null for one row set per series. */
	groupBy: string[] | null;
	originMs: number;
	gMs: number;
	nb: number;
	reveal: Reveal;
	/** Read the hourly span rollup instead of raw spans (plan.ts decides). */
	useRollup: boolean;
};

export type BuiltSql = { sql: string; params: Record<string, string | number> };

/** Rows a sample's previous value is looked for before the window, for counters. */
export const COUNTER_LOOKBACK_MS = 5 * 60_000;
export const REGEX_MAX_LENGTH = 512;

/**
 * Whether ClickHouse (RE2) evaluates a regex safely and as PromQL means it.
 * RE2 runs in linear time, so the risk is not a slow regex but one RE2 does
 * not accept or reads differently: lookaround, backreferences, atomic groups.
 */
export function checkRegex(value: string): void {
	const m = getMessage();
	if (value.length > REGEX_MAX_LENGTH) throw new QueryError(400, "limit", m.QUERY_REGEX_TOO_LONG(REGEX_MAX_LENGTH));
	// Escaped backslashes first, so `\\1` (a backslash, then 1) is not a backreference.
	const bare = value.replace(/\\\\/g, "");
	if (/\(\?<?[=!]|\(\?>|\\[1-9]|\\k<|\(\?<[A-Za-z]/.test(bare)) {
		throw new QueryError(400, "unsupported", m.QUERY_REGEX_UNSUPPORTED);
	}
	try {
		new RegExp(value);
	} catch {
		throw new QueryError(400, "parse", m.QUERY_REGEX_INVALID);
	}
}

class Params {
	readonly values: Record<string, string | number> = {};
	private n = 0;
	add(prefix: string, value: string | number, type: string): string {
		const name = `${prefix}${this.n++}`;
		this.values[name] = value;
		return `{${name}:${type}}`;
	}
}

function msOf(column: string, type: TimeType): string {
	if (type === "dt64") return `toUnixTimestamp64Milli(${column})`;
	if (type === "dt") return `toInt64(toUnixTimestamp(${column})) * 1000`;
	// A day's line counts just after the start of its day (UTC).
	return `toInt64(toUnixTimestamp(toDateTime(${column}, 'UTC'))) * 1000 + 1`;
}

/** An index-friendly range on the raw column, a little wider than [lo, hi]; the exact edges are checked on `ts`. */
function coarseRange(column: string, type: TimeType, lo: string, hi: string): string {
	if (type === "dt64") return `${column} > fromUnixTimestamp64Milli(${lo}) AND ${column} <= fromUnixTimestamp64Milli(${hi})`;
	if (type === "dt") return `${column} >= toDateTime(intDiv(${lo}, 1000)) AND ${column} <= toDateTime(intDiv(${hi}, 1000) + 1)`;
	return `${column} >= toDate(toDateTime(intDiv(${lo}, 1000), 'UTC')) - 1 AND ${column} <= toDate(toDateTime(intDiv(${hi}, 1000), 'UTC'))`;
}

function pseudonym(expr: string, kind: "person" | "address", salt: string): string {
	return `if(${expr} = '', '', concat('${kind}-', substring(lower(hex(SHA256(concat(${salt}, ${expr})))), 1, 12)))`;
}

function matcherSql(expr: string, matcher: Matcher, p: Params): string {
	if (matcher.op === "=" || matcher.op === "!=") return `${expr} ${matcher.op} ${p.add("v", matcher.value, "String")}`;
	checkRegex(matcher.value);
	const re = p.add("re", `^(?:${matcher.value})$`, "String");
	return matcher.op === "=~" ? `match(${expr}, ${re})` : `NOT match(${expr}, ${re})`;
}

type Shape = {
	/** FROM … with any ARRAY JOIN. */
	from: string;
	where: string[];
	ts: string;
	timeColumn: string;
	timeType: TimeType;
	value: string;
	/** Label name → SQL; `null` for a label the source never has (''). */
	label: (name: string) => string;
	/** Every label as (name, SQL) for a per-series read of a fixed source; null for OTel's open set. */
	allLabels: [string, string][] | null;
	/** Per-series read of an OTel metric: the attributes as one sorted array of pairs. */
	labelArray?: string;
	counter: boolean;
	/** Series identity for counters' previous sample. */
	seriesKey?: string;
	temporality?: string;
};

function staticShape(source: StaticSource, plan: FetchPlan, p: Params, salt: () => string, tenant: string): Shape {
	const rollup = plan.useRollup && source.rollup ? source.rollup : null;
	const labels = rollup ? rollup.labels : source.labels;
	const sensitive = source.sensitive ?? {};
	const label = (name: string): string => {
		if (name === "le" && source.buckets) return "if(isInfinite(le_bound), '+Inf', toString(le_bound))";
		const expr = labels[name];
		if (!expr) return "''";
		const kind = sensitive[name];
		if (kind && !plan.reveal[kind]) return pseudonym(expr, kind, salt());
		return expr;
	};
	const where = [...(rollup ? rollup.where : source.where)];
	if (source.tenant) {
		if (!/^[A-Za-z0-9_-]{1,64}$/.test(tenant)) throw new QueryError(503, "unavailable", getMessage().DATABASE_CONFIG_NOT_FOUND);
		where.push(`database_config_id = ${p.add("tenant", tenant, "String")}`);
	}
	let from = source.from;
	let value = rollup ? rollup.value : source.value;
	if (rollup) from = ROLLUP_FROM;
	else if (source.buckets) {
		from = `${source.from} ARRAY JOIN [${[...source.buckets.bounds.map((b) => String(b)), "inf"].join(", ")}] AS le_bound`;
		value = `toFloat64((${source.buckets.of}) <= le_bound)`;
	}
	const names = Object.keys(labels).concat(source.buckets ? ["le"] : []);
	return {
		from,
		where,
		ts: rollup ? "toInt64(toUnixTimestamp(hour)) * 1000 + 3600000" : msOf(source.time.column, source.time.type),
		timeColumn: rollup ? "hour" : source.time.column,
		timeType: rollup ? "dt" : source.time.type,
		value: `toFloat64(${value})`,
		label,
		allLabels: names.map((n) => [n, label(n)]),
		counter: false,
	};
}

/** The hourly span rollup (trace-rollups/schema.ts), beside the traces table. */
export const ROLLUP_FROM = "shield360_trace_rollup_1h";

function otelShape(source: Extract<ResolvedSource, { type: "otel" }>, p: Params): Shape {
	const table = OTEL_METRICS.tables[source.table];
	const where = [`MetricName = ${p.add("metric", source.metric, "String")}`];
	const attr = (name: string) => {
		const key = p.add("lk", name, "String");
		return `if(mapContains(Attributes, ${key}), Attributes[${key}], ResourceAttributes[${key}])`;
	};
	const merged = "mapUpdate(ResourceAttributes, Attributes)";
	const identity = "cityHash64(ServiceName, mapKeys(Attributes), mapValues(Attributes), mapKeys(ResourceAttributes), mapValues(ResourceAttributes))";
	if (source.table === "histogram" && source.part === "bucket") {
		const le = "if(isInfinite(hb.1), '+Inf', toString(hb.1))";
		return {
			from: `${table} ARRAY JOIN arrayZip(arrayConcat(ExplicitBounds, [inf]), arrayCumSum(BucketCounts)) AS hb`,
			where,
			ts: msOf("TimeUnix", "dt64"),
			timeColumn: "TimeUnix",
			timeType: "dt64",
			value: "toFloat64(hb.2)",
			label: (name) => (name === "le" ? le : attr(name)),
			allLabels: null,
			labelArray: `arraySort(arrayPushBack(arrayZip(mapKeys(${merged}), mapValues(${merged})), ('le', ${le})))`,
			counter: true,
			seriesKey: `cityHash64(${identity}, hb.1)`,
			temporality: "AggregationTemporality",
		};
	}
	const value = source.part === "count" ? "toFloat64(Count)" : source.part === "sum" ? "toFloat64(Sum)" : "toFloat64(Value)";
	return {
		from: table,
		where,
		ts: msOf("TimeUnix", "dt64"),
		timeColumn: "TimeUnix",
		timeType: "dt64",
		value,
		label: attr,
		allLabels: null,
		labelArray: `arraySort(arrayZip(mapKeys(${merged}), mapValues(${merged})))`,
		counter: source.kind === "counter",
		seriesKey: identity,
		temporality: source.table === "gauge" ? undefined : "AggregationTemporality",
	};
}

/** Statistics per bucket: sums of values and of counter increases, count, min, max, and the last sample's value, increase and gap. */
const STATS = "sum(v) AS sv, sum(d) AS sd, count() AS c, min(v) AS mn, max(v) AS mx, argMax(v, ts) AS lv, argMax(d, ts) AS ld, argMax(dt, ts) AS ldt";

/**
 * The SQL for one selector's read. `limit` caps the rows (series × buckets);
 * one more than it means the read was too wide (plan.ts refuses it).
 */
export function buildFetchSql(plan: FetchPlan, limit: number, ctx: { tenant: string; salt: string }): BuiltSql {
	const p = new Params();
	let saltRef: string | null = null;
	const salt = () => (saltRef ??= p.add("salt", ctx.salt, "String"));
	const shape = plan.source.type === "static" ? staticShape(plan.source.source, plan, p, salt, ctx.tenant) : otelShape(plan.source, p);

	// The columns the read returns: the group's labels, every fixed label, or OTel's label array.
	let columns: [string, string][];
	if (plan.groupBy) columns = plan.groupBy.map((name) => [name, shape.label(name)]);
	else if (shape.allLabels) columns = shape.allLabels;
	else columns = [["__labels", shape.labelArray as string]];
	const aliases = columns.map((_, i) => `l${i}`);
	const projected = columns.map(([, expr], i) => `${expr} AS l${i}`);

	const o = p.add("o", plan.originMs, "Int64");
	const hi = p.add("hi", plan.originMs + plan.nb * plan.gMs, "Int64");
	const g = p.add("g", plan.gMs, "Int64");
	const lo = shape.counter ? p.add("lo", plan.originMs - COUNTER_LOOKBACK_MS, "Int64") : o;

	const where = [coarseRange(shape.timeColumn, shape.timeType, lo, hi), ...shape.where, ...plan.matchers.map((m) => matcherSql(shape.label(m.label), m, p))];

	let samples: string;
	if (shape.counter) {
		const temporality = shape.temporality ?? "2";
		const raw = `SELECT ${[...projected, `${shape.seriesKey} AS sk`, `${shape.ts} AS ts`, `${shape.value} AS v`, `${temporality} AS temp`].join(", ")} FROM ${shape.from} WHERE ${where.join(" AND ")}`;
		const lagged = `SELECT *, lagInFrame(toNullable(v)) OVER w AS pv, lagInFrame(toNullable(ts)) OVER w AS pts FROM (${raw}) WINDOW w AS (PARTITION BY sk ORDER BY ts ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)`;
		// Delta temporality (1): each sample is the increase. Cumulative: the
		// difference from the previous sample, or the sample itself after a reset.
		samples = `SELECT ${[...aliases, "ts", "v", "if(temp = 1, v, if(isNull(pv), 0, if(v >= pv, v - assumeNotNull(pv), v))) AS d", "if(isNull(pts), 0, ts - assumeNotNull(pts)) AS dt"].join(", ")} FROM (${lagged})`;
	} else {
		samples = `SELECT ${[...projected, `${shape.ts} AS ts`, `${shape.value} AS v`, "v AS d", "toInt64(0) AS dt"].join(", ")} FROM ${shape.from} WHERE ${where.join(" AND ")}`;
	}
	const bucketed = `SELECT ${[...aliases, "ts", "v", "d", "dt", `intDiv(ts - ${o} - 1, ${g}) AS b`].join(", ")} FROM (${samples}) WHERE ts > ${o} AND ts <= ${hi}`;
	const keys = [...aliases, "b"].join(", ");
	const sql = `SELECT ${keys}, ${STATS} FROM (${bucketed}) GROUP BY ${keys} ORDER BY ${keys} LIMIT ${p.add("limit", limit + 1, "UInt32")}`;
	return { sql, params: p.values };
}

/** The label names of a read's columns, in order (for reading its rows back). */
export function columnLabels(plan: FetchPlan): string[] | null {
	if (plan.groupBy) return plan.groupBy;
	if (plan.source.type === "static") {
		const s = plan.source.source;
		const labels = plan.useRollup && s.rollup ? s.rollup.labels : s.labels;
		return Object.keys(labels).concat(s.buckets ? ["le"] : []);
	}
	return null;
}
