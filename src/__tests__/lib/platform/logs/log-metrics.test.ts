// SHIELD: log-based metrics — checking a definition, the compute and read
// queries (bound values only, bounded), point rows, the compute window, the
// scheduled run (claims, failures keep the watermark) and the alert rule's
// parameters and rows.

import { parseLogMetric } from "@/lib/platform/logs/metrics/model";
import { buildLogMetricAlertQuery, buildLogMetricComputeQuery, buildLogMetricPointsQuery, MAX_GROUPS_PER_BUCKET, toPointRows } from "@/lib/platform/logs/metrics/sql";
import { computeWindow, failureCode, INITIAL_BACKFILL_MS, LAG_MS, runLogMetrics, type DueMetric, type LogMetricDeps } from "@/lib/platform/logs/metrics/run";
import { toSeries } from "@/lib/platform/logs/metrics/points";
import { logMetricRows, parseLogMetricRuleParams } from "@/lib/alerts/log-rules/metric";
import { parseRuleParams, RULE_TYPE_DEFINITIONS } from "@/lib/alerts/rules/types";

const valid = { key: "checkout.latency", name: "Checkout latency", aggregation: "p95", attribute: "duration_ms", conditions: [{ field: "service", op: "eq", values: ["checkout"] }], groupBy: ["environment"], intervalSec: 60 };

describe("parseLogMetric", () => {
	it("accepts a count and an attribute aggregate", () => {
		expect(parseLogMetric({ key: "errors", name: "Errors", aggregation: "count" })[1]).toMatchObject({ attribute: null, conditions: [], groupBy: [], intervalSec: 60, enabled: true });
		expect(parseLogMetric(valid)[1]).toMatchObject({ aggregation: "p95", attribute: "duration_ms", groupBy: ["environment"] });
	});

	it("refuses bad keys, measures, attributes, intervals and groups", () => {
		const bad = [
			{ ...valid, key: "Checkout" },
			{ ...valid, key: "x".repeat(81) },
			{ ...valid, aggregation: "median" },
			{ ...valid, attribute: undefined },
			{ ...valid, attribute: "body" },
			{ ...valid, intervalSec: 30 },
			{ ...valid, groupBy: ["service", "severity", "environment", "scope"] },
			{ ...valid, groupBy: ["body"] },
			{ ...valid, name: "" },
			{ ...valid, conditions: [{ field: "body", op: "eq", values: ["x"] }] },
		];
		for (const body of bad) expect(parseLogMetric(body)[0]).toBeTruthy();
		expect(parseLogMetric([])[0]).toBeTruthy();
	});

	it("keeps the key on update and refuses a change to it", () => {
		const [, existing] = parseLogMetric(valid);
		expect(parseLogMetric({ name: "Renamed" }, existing)[1]).toMatchObject({ key: "checkout.latency", name: "Renamed", aggregation: "p95" });
		expect(parseLogMetric({ key: "other" }, existing)[0]).toBeTruthy();
	});
});

describe("queries", () => {
	it("computes in whole buckets with every typed value bound", () => {
		const [, def] = parseLogMetric({ ...valid, conditions: [{ field: "http.route", op: "eq", values: ["/pay'; DROP TABLE x"] }] });
		const q = buildLogMetricComputeQuery(def!, new Date(60_000), new Date(180_000));
		expect(q.sql).not.toContain("DROP");
		expect(q.sql).not.toContain("duration_ms");
		expect(q.sql).toContain("quantile(0.95)");
		expect(q.sql).toContain("isNotNull(toFloat64OrNull(");
		expect(q.sql).toContain(`LIMIT ${MAX_GROUPS_PER_BUCKET} BY bucket`);
		expect(q.sql).toContain("TimestampTime >=");
		expect(Object.values(q.params)).toEqual(expect.arrayContaining([60_000, 180_000, 60, "duration_ms", ["/pay'; drop table x"]]));
	});

	it("counts without an attribute", () => {
		const [, def] = parseLogMetric({ key: "n", name: "N", aggregation: "count" });
		const q = buildLogMetricComputeQuery(def!, new Date(0), new Date(60_000));
		expect(q.sql).toContain("toFloat64(count()) AS value");
		expect(q.sql).not.toContain("GROUP BY bucket, g0");
	});

	it("reads points and alert readings by bound metric id", () => {
		const p = buildLogMetricPointsQuery("m1", new Date(0), new Date(60_000));
		expect(p.sql).toContain("FINAL");
		expect(Object.values(p.params)).toContain("m1");
		const a = buildLogMetricAlertQuery({ metricId: "m1", aggregate: "last", windowSec: 300, minSamples: 5, operator: "lt" }, new Date(600_000));
		expect(a.sql).toContain("argMax(value, bucket_start)");
		expect(a.sql).toContain("HAVING samples >=");
		expect(a.sql).toContain("ORDER BY value ASC");
		expect(Object.values(a.params)).toEqual(expect.arrayContaining(["m1", 300, 5]));
	});

	it("turns compute rows into keyed point rows", () => {
		const rows = toPointRows({ id: "m1", key: "k", groupBy: ["service"] }, [{ bucket: 120, g0: "pay", samples: "3", value: "7.5" }, { bucket: "x", value: 1 }]);
		expect(rows).toEqual([{ metric_id: "m1", metric: "k", bucket_start: "1970-01-01 00:02:00", group_key: '["pay"]', labels: { service: "pay" }, value: 7.5, samples: 3 }]);
		expect(toSeries([{ bucket: 120, group_key: '["pay"]', labels: { service: "pay" }, value: 1, samples: 1 }, { bucket: 180, group_key: '["pay"]', labels: { service: "pay" }, value: 2, samples: 1 }])).toEqual([
			{ group: { service: "pay" }, points: [{ t: 120_000, value: 1, samples: 1 }, { t: 180_000, value: 2, samples: 1 }] },
		]);
	});
});

describe("computeWindow", () => {
	const now = 10 * 3_600_000 + 45_000;
	it("backfills an hour for a new metric", () => {
		const w = computeWindow({ computedUntil: null, intervalSec: 60 }, now)!;
		expect(w.until.getTime()).toBe(Math.floor((now - LAG_MS) / 60_000) * 60_000);
		expect(w.until.getTime() - w.since.getTime()).toBe(INITIAL_BACKFILL_MS);
	});
	it("recomputes the last two buckets and stops at whole buckets", () => {
		const until = Math.floor((now - LAG_MS) / 60_000) * 60_000;
		const w = computeWindow({ computedUntil: new Date(until - 60_000), intervalSec: 60 }, now)!;
		expect(w.since.getTime()).toBe(until - 3 * 60_000);
		expect(w.until.getTime()).toBe(until);
		expect(computeWindow({ computedUntil: new Date(until), intervalSec: 60 }, now)).toBeNull();
	});
	it("does not crawl after a long outage", () => {
		const w = computeWindow({ computedUntil: new Date(0), intervalSec: 60 }, now)!;
		expect(w.until.getTime() - w.since.getTime()).toBeLessThanOrEqual(INITIAL_BACKFILL_MS + 2 * 60_000);
	});
});

describe("runLogMetrics", () => {
	const metric = (id: string, tenant = "db1"): DueMetric => ({ id, key: id, organisationId: "o1", databaseConfigId: tenant, aggregation: "count", attribute: null, conditions: [], groupBy: [], intervalSec: 60, computedUntil: null, lastRunAt: null, createdAt: new Date(0) });
	function deps(over: Partial<LogMetricDeps> = {}) {
		const finish = jest.fn().mockResolvedValue(undefined);
		const insert = jest.fn().mockResolvedValue("ok");
		const read = jest.fn().mockResolvedValue([{ bucket: 60, samples: 2, value: 2 }]);
		const d: LogMetricDeps = {
			clock: () => 10 * 3_600_000,
			due: async () => [metric("a"), metric("b")],
			claim: async (id) => id !== "b",
			finish,
			allowsModule: async () => true,
			io: async () => ({ read, readCollector: read, insert, queries: () => 0 }) as never,
			...over,
		};
		return { d, finish, insert, read };
	}

	it("computes claimed metrics, writes points and moves the watermark", async () => {
		const { d, finish, insert } = deps();
		const summary = await runLogMetrics(d);
		expect(summary).toMatchObject({ considered: 2, computed: 1, points: 1, failed: 0 });
		expect(insert.mock.calls[0][0]).toBe("shield360_log_metric_points");
		expect(finish).toHaveBeenCalledWith("a", { computedUntil: expect.any(Date) });
	});

	it("keeps the watermark and records a code when a read fails", async () => {
		const { d, finish } = deps({ io: async () => ({ read: jest.fn().mockRejectedValue(new Error("TIMEOUT_EXCEEDED: secret host")), insert: jest.fn() }) as never });
		const summary = await runLogMetrics(d);
		expect(summary.failed).toBe(1);
		expect(finish).toHaveBeenCalledWith("a", { error: "overload" });
	});

	it("treats a missing points table as a failure, and skips organisations without the module", async () => {
		const { d, finish } = deps({ io: async () => ({ read: jest.fn().mockResolvedValue([]), insert: jest.fn().mockResolvedValue("missing") }) as never });
		await runLogMetrics(d);
		expect(finish).toHaveBeenCalledWith("a", { error: "missing_table" });
		const skipped = deps({ allowsModule: async () => false });
		expect((await runLogMetrics(skipped.d)).computed).toBe(0);
	});

	it("names failures by code only", () => {
		expect(failureCode(new Error("connect ECONNREFUSED 10.0.0.1"))).toBe("read_failed");
	});
});

describe("log_metric alert rule", () => {
	it("is a fast rule with its own kind", () => {
		expect(RULE_TYPE_DEFINITIONS.log_metric).toMatchObject({ kind: "log.metric", cadence: "fast" });
	});
	it("checks its parameters", () => {
		expect(parseRuleParams("log_metric", { metricId: "m1", aggregate: "avg", operator: "gt", threshold: 3, windowSec: 600, minSamples: 1 })[0]).toBeNull();
		expect(parseLogMetricRuleParams({ metricId: "", aggregate: "avg", operator: "gt", threshold: 1, windowSec: 600, minSamples: 0 })[0]).toBeTruthy();
		expect(parseLogMetricRuleParams({ metricId: "m1", aggregate: "p95", operator: "gt", threshold: 1, windowSec: 600, minSamples: 0 })[0]).toBeTruthy();
		expect(parseLogMetricRuleParams({ metricId: "m1", aggregate: "sum", operator: "gt", threshold: 1, windowSec: 30, minSamples: 0 })[0]).toBeTruthy();
	});
	it("groups alert rows by the metric's labels", () => {
		expect(logMetricRows([{ labels: { service: "pay" }, samples: "4", value: "9" }])).toEqual([{ group: { service: "pay" }, samples: 4, value: 9 }]);
		expect(logMetricRows(null)).toEqual([]);
	});
});
