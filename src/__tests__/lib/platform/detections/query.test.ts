/**
 * @jest-environment node
 *
 * SHIELD: detection queries — every collector query carries its tenant's
 * predicate and a trace query runs on the tenant's own connection; values
 * reach SQL escaped; every query is bounded by time and a LIMIT; and the
 * shared operators mean the same in SQL and in memory.
 */
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { absenceQuery, bucketQuery, costSql, eventsQuery, filtersSql, firstSeenQuery, tenantWhere, usedModelsQuery } from "@/lib/platform/detections/query";
import { SIGNALS, signalByKey } from "@/lib/platform/detections/signals";
import { LIMITS, type BaselineDefinition, type FirstSeenDefinition, type AbsenceDefinition, type ThresholdDefinition } from "@/lib/platform/detections/types";
import { conditionMatches, conditionSql, RULE_CONDITION_OPERATORS } from "@/lib/platform/rule-engine/operators";

const TENANT = "cfg_tenant_a";
const END = new Date("2026-10-01T12:00:00.000Z");
const ctx = { tenantId: TENANT };

const threshold = (over: Partial<ThresholdDefinition> = {}): ThresholdDefinition => ({
	kind: "threshold",
	signal: "guard_decisions",
	filters: [],
	aggregate: { fn: "count" },
	groupBy: "person",
	comparator: "gt",
	value: 20,
	windowMinutes: 60,
	...over,
});

const guard = signalByKey("guard_decisions")!;
const traces = signalByKey("agent_tool_calls")!;

describe("tenancy", () => {
	it("puts the tenant's predicate in every query over a shared collector table", () => {
		for (const signal of SIGNALS.filter((s) => s.tenancy === "column")) {
			const dim = Object.keys(signal.dimensions)[0] as never;
			const queries = [
				bucketQuery({ ...threshold(), signal: signal.key, groupBy: dim }, signal, ctx, { end: END, windowMinutes: 60, totalBuckets: 1, evalBuckets: 1 }),
				firstSeenQuery({ kind: "first_seen", signal: signal.key, filters: [], field: dim, groupBy: null, lookbackDays: 30, windowMinutes: 60 }, signal, ctx, new Date(END.getTime() - 3600_000), END),
				absenceQuery({ kind: "absence", signal: signal.key, filters: [], groupBy: dim, silentMinutes: 60, expectedDays: 1 }, signal, ctx, new Date(END.getTime() - 86400_000), END),
				eventsQuery(signal, dim, [], ctx, new Date(END.getTime() - 3600_000), END),
			];
			for (const q of queries) expect(q).toContain(tenantPredicate(TENANT));
		}
	});

	it("reads traces on the tenant's own connection, with no shared-table predicate to add", () => {
		expect(tenantWhere(traces, TENANT)).toEqual([]);
		expect(eventsQuery(traces, "session", [], ctx, new Date(END.getTime() - 60_000), END)).not.toContain("database_config_id");
	});

	it("refuses to build a query without a well-formed tenant", () => {
		for (const bad of ["", "x' OR '1'='1", "a b", "a".repeat(65)]) {
			expect(() => bucketQuery(threshold(), guard, { tenantId: bad }, { end: END, windowMinutes: 60, totalBuckets: 1, evalBuckets: 1 })).toThrow();
			expect(() => tenantWhere(traces, bad)).toThrow();
		}
	});

	it("refuses a PostgreSQL signal", () => {
		const alerts = signalByKey("alert_events")!;
		expect(() => eventsQuery(alerts, "machine", [], ctx, END, END)).toThrow();
	});
});

describe("values", () => {
	it("escapes every filter value", () => {
		const evil = "x' OR 1=1 --\\";
		const sql = filtersSql(guard, [
			{ field: "client", operator: "equals", value: evil },
			{ field: "tool", operator: "in", value: `a,${evil}` },
			{ field: "kinds", operator: "regex", value: "a'b" },
		]).join(" ");
		expect(sql).toContain("'x\\' OR 1=1 --\\\\'");
		expect(sql).not.toMatch(/[^\\]' OR 1=1/);
		expect(sql).toContain("match(kinds, 'a\\'b')");
	});

	it("parses numbers rather than quoting them", () => {
		const injection = signalByKey("injection_detections")!;
		expect(filtersSql(injection, [{ field: "score", operator: "gte", value: "0.8" }])[0]).toBe("(toFloat64(toFloat64OrZero(score)) >= 0.8)");
		expect(() => filtersSql(injection, [{ field: "score", operator: "gte", value: "1; DROP" }])).toThrow();
		expect(() => filtersSql(injection, [{ field: "score", operator: "contains", value: "1" }])).toThrow();
	});

	it("refuses a field the signal does not have", () => {
		expect(() => filtersSql(guard, [{ field: "user_name", operator: "equals", value: "x" }])).toThrow();
		expect(() => filtersSql(guard, [{ field: "findings", operator: "contains", value: "x" }])).toThrow();
	});

	it("prices cost with escaped model names, and costs nothing without prices", () => {
		expect(costSql([])).toBe("toFloat64(0)");
		const sql = costSql([{ model: "gpt-5'x", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 }]);
		expect(sql).toContain("'gpt-5\\'x'");
		expect(sql).toContain("1.250000000");
	});

	it("selects nothing a filter-only field holds", () => {
		const sql = eventsQuery(traces, "session", [{ field: "args", operator: "contains", value: ".env" }], ctx, new Date(END.getTime() - 60_000), END);
		const select = sql.slice(0, sql.indexOf("FROM"));
		expect(select).not.toContain("tool.args");
	});
});

describe("bounds", () => {
	it("bounds every query by its time column and a LIMIT", () => {
		const base: BaselineDefinition = { kind: "baseline", signal: "usage", filters: [], aggregate: { fn: "sum", measure: "cost_usd" }, groupBy: "person", windowMinutes: 1440, historyDays: 14, seasonality: "none", method: "ratio", threshold: 3, minVolume: 5 };
		const usage = signalByKey("usage")!;
		const queries = [
			bucketQuery(base, usage, ctx, { end: END, windowMinutes: 1440, totalBuckets: 15, evalBuckets: 1 }),
			firstSeenQuery({ kind: "first_seen", signal: "usage", filters: [], field: "model", groupBy: null, lookbackDays: 30, windowMinutes: 60 } as FirstSeenDefinition, usage, ctx, new Date(END.getTime() - 3600_000), END),
			absenceQuery({ kind: "absence", signal: "usage", filters: [], groupBy: "machine", silentMinutes: 60, expectedDays: 1 } as AbsenceDefinition, usage, ctx, new Date(END.getTime() - 86400_000), END),
			eventsQuery(usage, "person", [], ctx, new Date(END.getTime() - 3600_000), END),
			usedModelsQuery(usage, ctx, new Date(END.getTime() - 3600_000), END),
		];
		for (const q of queries) {
			expect(q).toMatch(/timestamp >= fromUnixTimestamp64Milli\(toInt64\(\d+\), 'UTC'\)/);
			expect(q).toMatch(/timestamp < fromUnixTimestamp64Milli\(toInt64\(\d+\), 'UTC'\)/);
			expect(q).toMatch(/LIMIT \d+/);
			expect(q).toContain(" FINAL");
		}
		expect(queries[0]).toContain(`LIMIT ${LIMITS.maxBucketRows}`);
		expect(queries[3]).toContain(`LIMIT ${LIMITS.maxEventRows}`);
	});

	it("reads the whole history window for a baseline, and only the same hour of earlier weeks with seasonality", () => {
		const usage = signalByKey("usage")!;
		const def: BaselineDefinition = { kind: "baseline", signal: "usage", filters: [], aggregate: { fn: "count" }, groupBy: "person", windowMinutes: 60, historyDays: 14, seasonality: "hour_of_week", method: "zscore", threshold: 3, minVolume: 0 };
		const sql = bucketQuery(def, usage, ctx, { end: END, windowMinutes: 60, totalBuckets: 1 + 336, evalBuckets: 1, stride: 168 });
		expect(sql).toContain("b % 168 = 0");
		expect(sql).toContain(`toInt64(${END.getTime() - 337 * 3600_000})`);
	});

	it("drops empty groups", () => {
		const sql = bucketQuery(threshold(), guard, ctx, { end: END, windowMinutes: 60, totalBuckets: 1, evalBuckets: 1 });
		expect(sql).toContain("HAVING g != ''");
	});
});

describe("operators", () => {
	it("are one list for match and detection rules", () => {
		expect(RULE_CONDITION_OPERATORS).toEqual(["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with", "regex", "in", "not_in", "gt", "gte", "lt", "lte", "between"]);
	});

	it("mean the same in memory as in SQL", () => {
		expect(conditionSql("a", "string", "starts_with", "x")).toBe("startsWith(a, 'x')");
		expect(conditionMatches("xyz", "string", "starts_with", "x")).toBe(true);
		expect(conditionMatches("b", "string", "in", "a, b")).toBe(true);
		expect(conditionMatches("c", "string", "not_in", "a,b")).toBe(true);
		expect(conditionMatches(5, "number", "between", "1,5")).toBe(true);
		expect(conditionMatches(6, "number", "between", "1,5")).toBe(false);
		expect(conditionMatches(true, "boolean", "equals", "true")).toBe(true);
		expect(conditionMatches("x", "string", "regex", "(")).toBe(false);
		expect(conditionSql("a", "number", "between", "1,5")).toBe("toFloat64(a) BETWEEN 1 AND 5");
		expect(conditionSql("a", "boolean", "not_equals", "true")).toBe("toUInt8(a) != 1");
	});
});

// SHIELD: security per app — the app dimension, the per-app signals, and the
// avg and p95 aggregates they need.
describe("per app", () => {
	const plan = { end: END, windowMinutes: 15, totalBuckets: 1, evalBuckets: 1 };

	it("groups guard decisions and injection detections by app, older SDK rows included", () => {
		expect(bucketQuery(threshold({ groupBy: "app" }), guard, ctx, plan)).toContain("SELECT if(app != '', app, if(source = 'sdk', client, '')) AS g");
		const injection = signalByKey("injection_detections")!;
		expect(bucketQuery(threshold({ signal: "injection_detections", groupBy: "app" }), injection, ctx, plan)).toContain("if(app != '', app, if(origin = 'api', client, ''))");
	});

	it("reads LLM spans per app on the tenant's own connection, with an error rate, p95 latency and cost per call", () => {
		const spans = signalByKey("llm_spans")!;
		expect(spans.tenancy).toBe("database");
		const errorRate = bucketQuery(threshold({ signal: "llm_spans", groupBy: "app", aggregate: { fn: "avg", measure: "errors" }, value: 0.1 }), spans, ctx, plan);
		expect(errorRate).toContain("ServiceName AS g");
		expect(errorRate).toContain("toFloat64(avg(toFloat64(StatusCode IN ('Error', 'STATUS_CODE_ERROR'))))");
		expect(errorRate).not.toContain(tenantPredicate(TENANT));
		expect(errorRate).toMatch(/LIMIT \d+/);
		const p95 = bucketQuery(threshold({ signal: "llm_spans", groupBy: "app", aggregate: { fn: "p95", measure: "duration_ms" } }), spans, ctx, plan);
		expect(p95).toContain("quantile(0.95)(toFloat64(Duration) / 1000000)");
		expect(p95).toContain("ServiceName != 'shield360-collector'");
	});

	it("filters an app by an escaped value", () => {
		const spans = signalByKey("llm_spans")!;
		const [sql] = filtersSql(spans, [{ field: "app", operator: "equals", value: "o'app" }]);
		expect(sql).toContain("o\\'app");
	});

	it("reads evaluation results per app without their explanations", () => {
		const evals = signalByKey("evaluation_results")!;
		const sql = bucketQuery(threshold({ signal: "evaluation_results", groupBy: "app", filters: [{ field: "failed", operator: "equals", value: "true" }] }), evals, ctx, plan);
		expect(sql).toContain("meta['service.name'] AS g");
		expect(sql).toContain("toUInt8(has(evaluationData.verdict, 'yes')) = 1");
		expect(sql).not.toContain("explanation");
	});
});
