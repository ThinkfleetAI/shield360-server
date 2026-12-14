jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));

import { QueryError } from "@/lib/query/errors";
import { buildFetchSql, checkRegex, type FetchPlan } from "@/lib/query/sql";
import { listStaticSources, staticSource, type ResolvedSource } from "@/lib/query/sources";

const reveal = { person: false, address: false };
const ctx = { tenant: "cfg_1", salt: "pseudonym-key" };
const base = { originMs: 1_700_000_000_000, gMs: 60_000, nb: 65, reveal, useRollup: false };
const fixed = (name: string): ResolvedSource => ({ type: "static", source: staticSource(name)! });
const otel = (table: "gauge" | "sum" | "histogram", part: "value" | "bucket" | "count" | "sum" = "value"): ResolvedSource => ({
	type: "otel",
	metric: "http.server.requests",
	table,
	part,
	kind: table === "gauge" ? "gauge" : "counter",
	workspace: "engineering",
	module: "observability",
	permission: "metrics.read",
});
const plan = (source: ResolvedSource, extra: Partial<FetchPlan> = {}): FetchPlan => ({ source, matchers: [], groupBy: null, ...base, ...extra });

const STATS = "sum(v) AS sv, sum(d) AS sd, count() AS c, min(v) AS mn, max(v) AS mx, argMax(v, ts) AS lv, argMax(d, ts) AS ld, argMax(dt, ts) AS ldt";
const NOT_CODING_AGENT =
	"empty(SpanAttributes['coding_agent.client']) AND empty(ResourceAttributes['coding_agent.client']) AND empty(SpanAttributes['coding_agent.session.id']) AND empty(ResourceAttributes['coding_agent.session.id']) AND (empty(ResourceAttributes['telemetry.distro.name']) OR ResourceAttributes['telemetry.distro.name'] != 'shield360-cli') AND NOT startsWith(SpanName, 'coding_agent.')";

describe("buildFetchSql — golden SQL and bound parameters", () => {
	it("a pushed-down sum by over an event source, with = and =~", () => {
		const built = buildFetchSql(
			plan(fixed("spans_total"), {
				groupBy: ["service"],
				matchers: [
					{ label: "service", op: "=", value: "api" },
					{ label: "operation", op: "=~", value: "GET .*" },
				],
			}),
			200_000,
			ctx
		);
		expect(built.sql).toBe(
			`SELECT l0, b, ${STATS} FROM (SELECT l0, ts, v, d, dt, intDiv(ts - {o0:Int64} - 1, {g2:Int64}) AS b FROM (SELECT ServiceName AS l0, toUnixTimestamp64Milli(Timestamp) AS ts, toFloat64(1) AS v, v AS d, toInt64(0) AS dt FROM otel_traces WHERE Timestamp > fromUnixTimestamp64Milli({o0:Int64}) AND Timestamp <= fromUnixTimestamp64Milli({hi1:Int64}) AND ${NOT_CODING_AGENT} AND ServiceName = {v3:String} AND match(SpanName, {re4:String})) WHERE ts > {o0:Int64} AND ts <= {hi1:Int64}) GROUP BY l0, b ORDER BY l0, b LIMIT {limit5:UInt32}`
		);
		expect(built.params).toEqual({ o0: 1_700_000_000_000, hi1: 1_700_003_900_000, g2: 60_000, v3: "api", re4: "^(?:GET .*)$", limit5: 200_001 });
	});

	it("an OTel counter read per series: previous sample per series, resets, delta temporality", () => {
		const built = buildFetchSql(plan(otel("sum"), { matchers: [{ label: "http.route", op: "!=", value: "/health" }] }), 200_000, ctx);
		expect(built.sql).toBe(
			`SELECT l0, b, ${STATS} FROM (SELECT l0, ts, v, d, dt, intDiv(ts - {o1:Int64} - 1, {g3:Int64}) AS b FROM (SELECT l0, ts, v, if(temp = 1, v, if(isNull(pv), 0, if(v >= pv, v - assumeNotNull(pv), v))) AS d, if(isNull(pts), 0, ts - assumeNotNull(pts)) AS dt FROM (SELECT *, lagInFrame(toNullable(v)) OVER w AS pv, lagInFrame(toNullable(ts)) OVER w AS pts FROM (SELECT arraySort(arrayZip(mapKeys(mapUpdate(ResourceAttributes, Attributes)), mapValues(mapUpdate(ResourceAttributes, Attributes)))) AS l0, cityHash64(ServiceName, mapKeys(Attributes), mapValues(Attributes), mapKeys(ResourceAttributes), mapValues(ResourceAttributes)) AS sk, toUnixTimestamp64Milli(TimeUnix) AS ts, toFloat64(Value) AS v, AggregationTemporality AS temp FROM otel_metrics_sum WHERE TimeUnix > fromUnixTimestamp64Milli({lo4:Int64}) AND TimeUnix <= fromUnixTimestamp64Milli({hi2:Int64}) AND MetricName = {metric0:String} AND if(mapContains(Attributes, {lk5:String}), Attributes[{lk5:String}], ResourceAttributes[{lk5:String}]) != {v6:String}) WINDOW w AS (PARTITION BY sk ORDER BY ts ROWS BETWEEN 1 PRECEDING AND CURRENT ROW))) WHERE ts > {o1:Int64} AND ts <= {hi2:Int64}) GROUP BY l0, b ORDER BY l0, b LIMIT {limit7:UInt32}`
		);
		expect(built.params).toEqual({ metric0: "http.server.requests", o1: 1_700_000_000_000, hi2: 1_700_003_900_000, g3: 60_000, lo4: 1_699_999_700_000, lk5: "http.route", v6: "/health", limit7: 200_001 });
	});

	it("an OTel gauge has no previous-sample step", () => {
		const built = buildFetchSql(plan(otel("gauge")), 1_000, ctx);
		expect(built.sql).toContain("FROM otel_metrics_gauge WHERE");
		expect(built.sql).not.toContain("lagInFrame");
	});

	it("OTel histogram buckets become cumulative `le` series, each its own counter", () => {
		const built = buildFetchSql(plan(otel("histogram", "bucket"), { groupBy: ["le"] }), 1_000, ctx);
		expect(built.sql).toContain("ARRAY JOIN arrayZip(arrayConcat(ExplicitBounds, [inf]), arrayCumSum(BucketCounts)) AS hb");
		expect(built.sql).toContain("if(isInfinite(hb.1), '+Inf', toString(hb.1)) AS l0");
		expect(built.sql).toContain("cityHash64(cityHash64(ServiceName, mapKeys(Attributes), mapValues(Attributes), mapKeys(ResourceAttributes), mapValues(ResourceAttributes)), hb.1) AS sk");
		expect(built.sql).toContain("toFloat64(hb.2) AS v");
		expect(buildFetchSql(plan(otel("histogram", "count")), 1_000, ctx).sql).toContain("toFloat64(Count) AS v");
		expect(buildFetchSql(plan(otel("histogram", "sum")), 1_000, ctx).sql).toContain("toFloat64(Sum) AS v");
	});

	it("span latency buckets come from fixed bounds", () => {
		const built = buildFetchSql(plan(fixed("span_duration_seconds_bucket"), { groupBy: ["le"] }), 1_000, ctx);
		expect(built.sql).toContain("FROM otel_traces ARRAY JOIN [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, inf] AS le_bound");
		expect(built.sql).toContain("toFloat64(toFloat64((Duration / 1e9) <= le_bound)) AS v");
	});

	it("collector sources bind the tenant; a malformed tenant is refused", () => {
		const built = buildFetchSql(plan(fixed("rasp_events_total"), { groupBy: ["attack"] }), 1_000, ctx);
		expect(built.sql).toContain("FROM shield360_rasp_events FINAL WHERE");
		expect(built.sql).toMatch(/database_config_id = \{tenant\d+:String\}/);
		expect(Object.values(built.params)).toContain("cfg_1");
		expect(() => buildFetchSql(plan(fixed("rasp_events_total")), 1_000, { ...ctx, tenant: "x' OR 1=1" })).toThrow(QueryError);
	});

	it("daily bills read the day column", () => {
		const built = buildFetchSql(plan(fixed("vendor_billed_cost_total"), { groupBy: ["product"] }), 1_000, ctx);
		expect(built.sql).toContain("toInt64(toUnixTimestamp(toDateTime(day, 'UTC'))) * 1000 + 1 AS ts");
		expect(built.sql).toContain("day >= toDate(toDateTime(intDiv(");
	});

	it("reads the hourly rollup when the plan says so", () => {
		const built = buildFetchSql(plan(fixed("spans_total"), { groupBy: ["service"], useRollup: true, gMs: 3_600_000, nb: 24 }), 1_000, ctx);
		expect(built.sql).toContain("FROM shield360_trace_rollup_1h WHERE hour >= toDateTime(intDiv(");
		expect(built.sql).toContain("toInt64(toUnixTimestamp(hour)) * 1000 + 3600000 AS ts");
		expect(built.sql).toContain("toFloat64(toFloat64(span_count)) AS v");
		expect(built.sql).toContain("is_coding_agent = 0");
	});

	it("an unknown label is the empty string, as in PromQL", () => {
		const built = buildFetchSql(plan(fixed("spans_total"), { matchers: [{ label: "nope", op: "=", value: "" }] }), 1_000, ctx);
		expect(built.sql).toMatch(/'' = \{v\d+:String\}/);
	});
});

describe("buildFetchSql — people and addresses", () => {
	it("pseudonymises people unless the reader may see them, keyed per organization", () => {
		const hidden = buildFetchSql(plan(fixed("ai_interactions_total"), { groupBy: ["person"] }), 1_000, ctx);
		expect(hidden.sql).toContain("concat('person-', substring(lower(hex(SHA256(concat({salt");
		expect(Object.values(hidden.params)).toContain("pseudonym-key");
		const shown = buildFetchSql(plan(fixed("ai_interactions_total"), { groupBy: ["person"], reveal: { person: true, address: false } }), 1_000, ctx);
		expect(shown.sql).toContain("user_name AS l0");
		expect(shown.sql).not.toContain("SHA256");
	});

	it("pseudonymises client networks unless the reader may block them", () => {
		const hidden = buildFetchSql(plan(fixed("edge_events_total"), { groupBy: ["client_network"] }), 1_000, ctx);
		expect(hidden.sql).toContain("concat('address-'");
		const shown = buildFetchSql(plan(fixed("edge_events_total"), { groupBy: ["client_network"], reveal: { person: false, address: true } }), 1_000, ctx);
		expect(shown.sql).not.toContain("concat('address-'");
	});

	it("no source puts a person or address in a label without marking it", () => {
		for (const s of listStaticSources()) {
			for (const [label, expr] of Object.entries(s.labels)) {
				if (/user_name|client\.ip|client\.network|\buser\b/.test(expr)) expect(s.sensitive?.[label]).toBeDefined();
			}
		}
	});
});

describe("buildFetchSql — injection attempts stay data", () => {
	const hostile = ["x' OR 1=1 --", "a'); DROP TABLE otel_traces; --", "{o0:Int64}", "\\'; SELECT 1", "x\nUNION ALL SELECT *"];

	it.each(hostile)("label value %p is bound, never spliced", (value) => {
		const clean = buildFetchSql(plan(fixed("spans_total"), { matchers: [{ label: "service", op: "=", value: "safe" }] }), 1_000, ctx);
		const built = buildFetchSql(plan(fixed("spans_total"), { matchers: [{ label: "service", op: "=", value }] }), 1_000, ctx);
		expect(built.sql).toBe(clean.sql);
		expect(Object.values(built.params)).toContain(value);
	});

	it.each(hostile)("OTel attribute name and metric name %p are bound", (value) => {
		const source = { ...(otel("gauge") as Extract<ResolvedSource, { type: "otel" }>), metric: value };
		const built = buildFetchSql(plan(source, { matchers: [{ label: value, op: "=", value: "v" }] }), 1_000, ctx);
		expect(built.sql).not.toContain(value);
		expect(Object.values(built.params)).toEqual(expect.arrayContaining([value]));
	});

	it("a regex is bound, anchored, and refused when RE2 could not run it as written", () => {
		const built = buildFetchSql(plan(fixed("spans_total"), { matchers: [{ label: "service", op: "!~", value: "a|b' OR '1'='1" }] }), 1_000, ctx);
		expect(built.sql).toMatch(/NOT match\(ServiceName, \{re\d+:String\}\)/);
		expect(Object.values(built.params)).toContain("^(?:a|b' OR '1'='1)$");
		for (const bad of ["(?=x)", "(?!x)", "(?<=x)", "(?<!x)", "(a)\\1", "(?<name>x)", "(?>x)"]) {
			expect(() => checkRegex(bad)).toThrow(QueryError);
		}
		expect(() => checkRegex("(")).toThrow(QueryError);
		expect(() => checkRegex("x".repeat(600))).toThrow(QueryError);
		expect(() => checkRegex("api-(v1|v2)\\\\1.*")).not.toThrow();
	});
});
