/**
 * @jest-environment node
 */
import type { MetricParams } from "@/lib/platform/common";
import {
	ATTRIBUTE_KEYS_TABLE,
	attributeKeysQueries,
	attributeKeysQuery,
	attributeKeysTableFor,
} from "@/lib/platform/telemetry/attribute-keys";
import {
	coverageQuery,
	covers,
	groupedRequestsFromMetrics,
	groupedRequestsQuery,
	metricsFastPathApplicable,
	metricsWhere,
	requestsPerTimeFromMetrics,
	requestsPerTimeQuery,
	SPAN_CALLS_METRIC,
} from "@/lib/platform/telemetry/ingest-metrics";
import { siblingTableFor } from "@/lib/platform/telemetry/table-ref";
import { exitCodeForMigrateOnly } from "@/lib/platform/clickhouse/migrate-only";

const params: MetricParams = {
	timeLimit: { start: "2026-09-20T00:00:00.000Z", end: "2026-09-21T00:00:00.000Z" } as MetricParams["timeLimit"],
	selectedConfig: { models: ["gpt-4o"], environments: ["prod"], customFilters: [], maxCost: 0 },
};

describe("siblingTableFor", () => {
	it("keeps the database of a qualified reference", () => {
		expect(siblingTableFor("acme.otel_traces", "otel_metrics_sum")).toBe("acme.otel_metrics_sum");
		expect(siblingTableFor("otel_traces", "otel_metrics_sum")).toBe("otel_metrics_sum");
		expect(attributeKeysTableFor("`db-1`.otel_traces")).toBe(`\`db-1\`.${ATTRIBUTE_KEYS_TABLE}`);
	});
});

describe("attribute keys", () => {
	it("creates the table, four materialized views and four backfills", () => {
		const queries = attributeKeysQueries();
		expect(queries).toHaveLength(9);
		expect(queries[0]).toContain(`CREATE TABLE IF NOT EXISTS ${ATTRIBUTE_KEYS_TABLE}`);
		expect(queries.filter((q) => q.includes("CREATE MATERIALIZED VIEW"))).toHaveLength(4);
		expect(queries.filter((q) => q.startsWith(`INSERT INTO ${ATTRIBUTE_KEYS_TABLE}`))).toHaveLength(4);
		expect(queries.join("\n")).toContain("ARRAY JOIN mapKeys(SpanAttributes)");
		expect(queries.join("\n")).toContain("ARRAY JOIN mapKeys(LogAttributes)");
	});

	it("builds a scoped keys query with services and a since bound, escaping values", () => {
		const sql = attributeKeysQuery({
			table: "acme.shield360_attribute_keys",
			signal: "traces",
			scope: "span",
			services: ["app", "it's"],
			since: "2026-09-20T00:00:00.000Z",
			limit: 99999,
		});
		expect(sql).toContain("WHERE signal = 'traces' AND scope = 'span' AND service_name IN ('app', 'it\\'s')");
		expect(sql).toContain("HAVING max(last_seen) >= parseDateTimeBestEffort('2026-09-20T00:00:00.000Z')");
		expect(sql).toContain("LIMIT 5000");
	});
});

describe("metricsFastPathApplicable", () => {
	it("accepts selections the series carry and rejects the rest", () => {
		expect(metricsFastPathApplicable(params)).toBe(true);
		expect(metricsFastPathApplicable({ ...params, operationType: "vectordb" })).toBe(false);
		expect(metricsFastPathApplicable({ ...params, statusCode: ["STATUS_CODE_ERROR"] })).toBe(false);
		expect(
			metricsFastPathApplicable({ ...params, selectedConfig: { customFilters: [{ key: "a", value: "b" }] } })
		).toBe(false);
		expect(metricsFastPathApplicable({ ...params, selectedConfig: { spanNames: ["x"] } })).toBe(false);
		expect(metricsFastPathApplicable({ timeLimit: {} } as MetricParams)).toBe(false);
	});
});

describe("queries", () => {
	it("carries the trace queries' exclusions and the selection into WHERE", () => {
		const where = metricsWhere(params, { status: true });
		expect(where).toContain("Attributes['coding_agent.client'] = ''");
		expect(where).toContain("Attributes['gen_ai.operation.name'] != 'vectordb'");
		expect(where).toContain("Attributes['gen_ai.request.model'] IN ('gpt-4o')");
		expect(where).toContain("Attributes['deployment.environment'] IN ('prod')");
		expect(where).toContain("Attributes['status.code'] IN ('STATUS_CODE_OK', 'STATUS_CODE_UNSET')");
	});

	it("shapes requests-per-time and grouped rows like the trace queries", () => {
		const perTime = requestsPerTimeQuery("acme.otel_metrics_sum", params, "hour");
		expect(perTime).toContain(`MetricName = '${SPAN_CALLS_METRIC}'`);
		expect(perTime).toContain("AS total");
		expect(perTime).toContain("formatDateTime(DATE_TRUNC('hour', TimeUnix), '%Y/%m/%d %R') AS request_time");

		const grouped = groupedRequestsQuery("acme.otel_metrics_sum", "acme.otel_metrics_histogram", params, "model");
		expect(grouped).toContain("Attributes['gen_ai.request.model'] AS group_value");
		expect(grouped).toContain("AS total_cost");
		expect(grouped).toContain("AS avg_duration_seconds");
		expect(groupedRequestsQuery("s", "h", params, "spanName")).toBeNull();
	});

	it("checks coverage from the first and the last data point", () => {
		const q = coverageQuery("acme.otel_metrics_sum", params);
		expect(q).toContain("min(TimeUnix) AS first_point");
		expect(q).toContain("max(TimeUnix) AS last_point");
		const end = "2026-09-20 23:59:30.000000000";
		expect(covers("2026-09-20 00:10:00.000000000", params, "hour", end)).toBe(true);
		expect(covers("2026-09-20 03:00:00.000000000", params, "hour", end)).toBe(false);
		expect(covers("2026-09-20 03:00:00.000000000", params, "day", end)).toBe(true);
		expect(covers(null, params, "hour", end)).toBe(false);
	});

	// SHIELD: a project that moved to its own database keeps a series that
	// starts in time but stops when the bundled collector stopped seeing it.
	it("declines a series that stops before the window ends", () => {
		expect(covers("2026-09-20 00:00:30.000000000", params, "hour", "2026-09-20 12:00:00.000000000")).toBe(false);
		expect(covers("2026-09-20 00:00:30.000000000", params, "hour", undefined)).toBe(false);
	});

	it("measures the end against now for a window that runs into the future", () => {
		const now = new Date("2026-09-20T12:00:00Z");
		expect(covers("2026-09-20 00:00:30.000000000", params, "hour", "2026-09-20 11:30:00.000000000", now)).toBe(true);
		expect(covers("2026-09-20 00:00:30.000000000", params, "hour", "2026-09-20 09:00:00.000000000", now)).toBe(false);
	});
});

describe("fast paths", () => {
	it("answers from the series when they cover the window", async () => {
		const run = jest
			.fn()
			.mockResolvedValueOnce({ data: [{ first_point: "2026-09-20 00:00:30.000000000", last_point: "2026-09-20 23:59:30.000000000" }] })
			.mockResolvedValueOnce({ data: [{ total: 5, request_time: "2026/09/20 00:00" }] });
		await expect(requestsPerTimeFromMetrics(params, "acme.otel_traces", "hour", run)).resolves.toEqual({
			data: [{ total: 5, request_time: "2026/09/20 00:00" }],
		});
		expect(run.mock.calls[1][0]).toContain("acme.otel_metrics_sum");
	});

	it("goes back to the spans when the series stopped early", async () => {
		const run = jest.fn().mockResolvedValueOnce({ data: [{ first_point: "2026-09-20 00:00:30.000000000", last_point: "2026-09-20 01:58:55.000000000" }] });
		await expect(requestsPerTimeFromMetrics(params, "acme.otel_traces", "hour", run)).resolves.toBeNull();
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("declines when there is no coverage, on an error, or for a grouping the series lack", async () => {
		const empty = jest.fn().mockResolvedValue({ data: [] });
		await expect(requestsPerTimeFromMetrics(params, "acme.otel_traces", "hour", empty)).resolves.toBeNull();
		const failing = jest.fn().mockResolvedValue({ err: "boom" });
		await expect(groupedRequestsFromMetrics(params, "acme.otel_traces", "model", failing)).resolves.toBeNull();
		const untouched = jest.fn();
		await expect(groupedRequestsFromMetrics(params, "acme.otel_traces", "spanName", untouched)).resolves.toBeNull();
		expect(untouched).not.toHaveBeenCalled();
		await expect(
			requestsPerTimeFromMetrics({ ...params, operationType: "vectordb" }, "t", "hour", untouched)
		).resolves.toBeNull();
	});
});

describe("exitCodeForMigrateOnly", () => {
	it("is zero only when this process migrated every tenant", () => {
		expect(exitCodeForMigrateOnly({ ran: true, migrated: 3, failed: [] })).toBe(0);
		expect(exitCodeForMigrateOnly({ ran: true, migrated: 2, failed: [{ databaseConfigId: "x", error: "e" }] })).toBe(1);
		expect(exitCodeForMigrateOnly({ ran: false, migrated: 0, failed: [], heldBy: "other" })).toBe(2);
	});
});
