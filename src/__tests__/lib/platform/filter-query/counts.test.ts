// SHIELD: shared filter bar — field counts stay cheap: the newest 6 hours of
// the range at most, a LIMIT on every list, a read budget, bound values, and
// nothing read from a source that is not the built-in ClickHouse.

jest.mock("@/lib/platform/common", () => ({
	OTEL_LOGS_TABLE_NAME: "otel_logs",
	OTEL_TRACES_TABLE_NAME: "otel_traces",
	OTEL_METRICS_GAUGE_TABLE_NAME: "otel_metrics_gauge",
	OTEL_METRICS_SUM_TABLE_NAME: "otel_metrics_sum",
	OTEL_METRICS_HISTOGRAM_TABLE_NAME: "otel_metrics_histogram",
	OTEL_METRICS_SUMMARY_TABLE_NAME: "otel_metrics_summary",
	OTEL_METRICS_EXPONENTIAL_HISTOGRAM_TABLE_NAME: "otel_metrics_exponential_histogram",
	dataCollector: jest.fn(),
	connectorReadDataCollector: jest.fn(),
}));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: async () => ({ table: "otel_traces", where: "1 = 1" }),
	scopedWhere: (_scope: unknown, where: string) => where,
	queryScopedTracesSql: jest.fn(),
}));
const mockContext = jest.fn();
jest.mock("@/lib/platform/connectors/datasource/facade", () => ({
	resolveSignalReadContext: (...args: unknown[]) => mockContext(...args),
	facadeErrorMessage: (e: unknown) => String(e),
}));

import { connectorReadDataCollector } from "@/lib/platform/common";
import { countWindow, FIELD_COUNT_LIMIT, FIELD_COUNT_SETTINGS, getFilterFieldKeys, getFilterFieldValues } from "@/lib/platform/filter-query/counts";

const day = { type: "CUSTOM", start: "2026-11-01T00:00:00.000Z", end: "2026-11-02T00:00:00.000Z" };
const read = connectorReadDataCollector as jest.Mock;

beforeEach(() => {
	read.mockReset().mockResolvedValue({ err: null, data: [{ scope: "attribute", key: "http.route", count: "7" }] });
	mockContext.mockReset().mockResolvedValue({ isBuiltIn: true, descriptor: { dbConfigId: "db-1" } });
});

it("cuts a long range to its newest 6 hours", () => {
	expect(countWindow(day as never)).toEqual({ start: "2026-11-01T18:00:00.000Z", end: "2026-11-02T00:00:00.000Z", clamped: true });
	expect(countWindow({ start: "2026-11-01T23:00:00.000Z", end: "2026-11-02T00:00:00.000Z" } as never).clamped).toBe(false);
});

it("lists keys with a LIMIT, a read budget and the window, on the project's database", async () => {
	const result = await getFilterFieldKeys("logs", { timeLimit: day, selectedConfig: {} } as never);
	const [[{ query, clickhouse_settings }, , dbConfigId]] = read.mock.calls;
	expect(dbConfigId).toBe("db-1");
	expect(query).toContain(`LIMIT ${FIELD_COUNT_LIMIT}`);
	expect(query).toContain("2026-11-01T18:00:00.000Z");
	expect(clickhouse_settings).toEqual(FIELD_COUNT_SETTINGS);
	expect(result.keys).toEqual(expect.arrayContaining([{ scope: "field", key: "severity", count: null }, { scope: "attribute", key: "http.route", count: 7 }]));
});

it("counts a field's values under the other filters, the key bound", async () => {
	read.mockResolvedValue({ err: null, data: [{ value: "/orders", count: 3 }] });
	const params = {
		timeLimit: day,
		selectedConfig: {
			filterClauses: [
				{ scope: "attribute", key: "http.route", op: "is", values: ["/cart"] },
				{ scope: "resource", key: "host.name", op: "is", values: ["pod-1"] },
			],
		},
	};
	const result = await getFilterFieldValues("logs", params as never, { scope: "attribute", key: "http.route" });
	const [[{ query, query_params }]] = read.mock.calls;
	expect(query).toContain("LogAttributes[{fc_key:String}]");
	expect(query).toContain(`LIMIT ${FIELD_COUNT_LIMIT}`);
	// Its own clause is left out, the others kept and bound.
	expect(query_params).toEqual({ fc_key: "http.route", fq0_k: "host.name", fq0_v: ["pod-1"] });
	expect(result.values).toEqual([{ value: "/orders", count: 3 }]);
});

it("reads nothing from a source that is not the built-in ClickHouse", async () => {
	mockContext.mockResolvedValue({ isBuiltIn: false, descriptor: {} });
	const result = await getFilterFieldValues("logs", { timeLimit: day, selectedConfig: {} } as never, { scope: "field", key: "service" });
	expect(result).toEqual(expect.objectContaining({ unsupported: true, values: [] }));
	expect(read).not.toHaveBeenCalled();
});
