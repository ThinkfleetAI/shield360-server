/** @jest-environment jsdom */
// SHIELD: shared filter bar — the clauses reach ClickHouse as bound
// parameters on every path that reads them (logs and metrics builders, the
// trace filter, the datasource round trip), malformed ones are refused by the
// shared validator, and the state carries from one list to the next.

jest.mock("@/lib/platform/common", () => ({
	OTEL_LOGS_TABLE_NAME: "otel_logs",
	OTEL_TRACES_TABLE_NAME: "otel_traces",
	OTEL_METRICS_GAUGE_TABLE_NAME: "otel_metrics_gauge",
	OTEL_METRICS_SUM_TABLE_NAME: "otel_metrics_sum",
	OTEL_METRICS_HISTOGRAM_TABLE_NAME: "otel_metrics_histogram",
	OTEL_METRICS_SUMMARY_TABLE_NAME: "otel_metrics_summary",
	OTEL_METRICS_EXPONENTIAL_HISTOGRAM_TABLE_NAME: "otel_metrics_exponential_histogram",
	dataCollector: jest.fn(),
}));

import { dataCollector } from "@/lib/platform/common";
import { getLogs, getMetrics } from "@/lib/platform/observability";
import { getFilterWhereCondition, sanitizeMetricsParams } from "@/helpers/server/platform";
import { metricParamsToShield360Query, toMetricParams } from "@/lib/platform/connectors/datasource/clickhouse/query-map";
import { prepareObservabilitySignalChange } from "@/helpers/client/observability";
import { recallQueryState, rememberQueryState } from "@/lib/platform/filter-query/state";
import { FILTER_BAR_INVALID } from "@/constants/messages/en";
import { countSql, filterClauseParams } from "@/lib/platform/telemetry/query-jobs/sql";
import type { FilterClause } from "@/lib/platform/filter-query/model";

const injection = "x' OR 1=1 --";
const clauses: FilterClause[] = [{ scope: "attribute", key: "http.route", op: "is", values: [injection] }];
const timeLimit = { type: "CUSTOM", start: "2026-11-01T00:00:00.000Z", end: "2026-11-02T00:00:00.000Z" };

beforeEach(() => {
	(dataCollector as jest.Mock).mockReset().mockResolvedValue({ data: [], err: null });
});

it("binds the clauses on the logs list (count and page)", async () => {
	await getLogs({ timeLimit, selectedConfig: { filterClauses: clauses } } as never);
	const calls = (dataCollector as jest.Mock).mock.calls;
	expect(calls.length).toBe(2);
	for (const [{ query, query_params }] of calls) {
		expect(query).toContain("toString(LogAttributes[{fq0_k:String}]) IN {fq0_v:Array(String)}");
		expect(query).not.toContain(injection);
		expect(query_params).toEqual(expect.objectContaining({ fq0_k: "http.route", fq0_v: [injection] }));
	}
});

it("binds the clauses on the metrics list across every metric table", async () => {
	await getMetrics({ timeLimit, selectedConfig: { filterClauses: clauses } } as never);
	for (const [{ query, query_params }] of (dataCollector as jest.Mock).mock.calls) {
		expect(query).toContain("Attributes[{fq0_k:String}]");
		expect(query).not.toContain(injection);
		expect(query_params).toEqual({ fq0_k: "http.route", fq0_v: [injection] });
	}
});

it("adds the clauses to the trace filter only for a caller that binds them", () => {
	const bound: Record<string, unknown> = {};
	const filter = { timeLimit, selectedConfig: { filterClauses: clauses } };
	expect(getFilterWhereCondition(filter as never, true, bound)).toContain("toString(SpanAttributes[{fq0_k:String}]) IN {fq0_v:Array(String)}");
	expect(bound).toEqual({ fq0_k: "http.route", fq0_v: [injection] });
	expect(getFilterWhereCondition(filter as never, true)).not.toContain("fq0");
});

it("refuses malformed clauses in the shared request validator", () => {
	expect(sanitizeMetricsParams({ timeLimit, selectedConfig: { filterClauses: [{ scope: "field", key: "service", op: "~", values: ["x"] }] } })).toBe(FILTER_BAR_INVALID);
	expect(sanitizeMetricsParams({ timeLimit, selectedConfig: { filterClauses: "service=x" } })).toBe(FILTER_BAR_INVALID);
	expect(sanitizeMetricsParams({ timeLimit, selectedConfig: { filterClauses: clauses } })).toBeNull();
});

it("keeps the clauses through the datasource query and back", () => {
	const query = metricParamsToShield360Query({ timeLimit, selectedConfig: { filterClauses: clauses } } as never, "logs");
	expect(query.filterClauses).toEqual(clauses);
	expect(toMetricParams(query).selectedConfig?.filterClauses).toEqual(clauses);
});

describe("carrying the state across pages", () => {
	it("keeps the clauses when the list changes signal, and clears the rest", () => {
		const updateFilter = jest.fn();
		prepareObservabilitySignalChange(jest.fn(), updateFilter, undefined, { filterClauses: clauses });
		expect(updateFilter).toHaveBeenCalledWith("selectedConfig", { filterClauses: clauses }, { clearFilter: true });
	});

	it("remembers the filter and range for the tab, checked as strictly as a URL", () => {
		rememberQueryState({ clauses, time: { type: "7D" } });
		expect(recallQueryState()).toEqual({ clauses, time: { type: "7D" } });
		window.sessionStorage.setItem("shield360.query-state.v1", JSON.stringify({ fq: JSON.stringify([["attribute", "a'] OR 1", "is", "x"]]), time: { type: "1Y" } }));
		expect(recallQueryState()).toEqual({ clauses: [], time: null });
	});
});

it("binds the clauses in a background query too (same names in the SQL and the parameters)", () => {
	const params = { timeLimit, selectedConfig: { filterClauses: clauses } };
	expect(countSql("otel_traces", params as never)).toContain("SpanAttributes[{fq0_k:String}]");
	expect(countSql("otel_traces", params as never)).not.toContain(injection);
	expect(filterClauseParams(params as never)).toEqual({ fq0_k: "http.route", fq0_v: [injection] });
});
