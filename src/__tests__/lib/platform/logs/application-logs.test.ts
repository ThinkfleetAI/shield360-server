/**
 * @jest-environment node
 *
 * SHIELD: application logs — the log explorer's read path. Severity is read
 * from SeverityNumber first; the explorer's filters (severity, every
 * environment, a trace's or span's logs, body search) survive the adapter
 * round trip; body search is a bound parameter, never query text; and the
 * list's second page is not empty.
 */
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
jest.mock("@/helpers/server/platform", () => ({
	dateTruncGroupingLogic: jest.fn(() => "hour"),
	getFilterWhereCondition: jest.fn(() => "trace_filter = 1"),
}));

const mockAdapter = {
	listLogs: jest.fn(),
	distinctValues: jest.fn(),
};
jest.mock("@/lib/platform/connectors/datasource/facade", () => ({
	resolveSignalReadContext: jest.fn(async () => ({ adapter: mockAdapter })),
	rethrowIfSourceFailure: jest.fn(),
	facadeErrorMessage: (e: unknown) => String(e),
}));

import { dataCollector } from "@/lib/platform/common";
import { getLogByRowId as getClickHouseLog, getLogs as getClickHouseLogs, getLogsConfig as getClickHouseLogsConfig, getSignalSummary, logTimestampHint, LOG_LOOKUP_WINDOW_SECONDS } from "@/lib/platform/observability";
import { getLogs, getLogsConfig } from "@/lib/platform/logs/read";
import { metricParamsToShield360Query, toMetricParams } from "@/lib/platform/connectors/datasource/clickhouse/query-map";
import { logSeverityLevel, LOG_LEVEL_SQL } from "@/lib/platform/logs/severity";
import { logDetailHref, logSpanHref, traceLogsHref, traceLogsWindow, TRACE_LOGS_WINDOW_MS } from "@/lib/platform/logs/links";
import { LOG_SOURCES, MAX_LOG_SEARCH_LENGTH } from "@/lib/platform/logs/filters";

const collector = dataCollector as jest.Mock;
const timeLimit = { type: "CUSTOM", start: "2026-10-28T00:00:00.000Z", end: "2026-10-29T00:00:00.000Z" };

beforeEach(() => {
	jest.clearAllMocks();
	collector.mockResolvedValue({ data: [], err: null });
});

describe("severity", () => {
	it.each([
		[undefined, 1, "trace"],
		[undefined, 5, "debug"],
		["WARN", 9, "info"], // the number wins
		[undefined, 13, "warn"],
		[undefined, 17, "error"],
		[undefined, 24, "fatal"],
		["Warning", 0, "warn"],
		["CRITICAL", undefined, "fatal"],
		["err", 0, "error"],
		["ERROR2", 0, "error"],
		["", 0, "info"],
		[null, null, "info"],
	])("text %p and number %p is %p", (text, number, level) => {
		expect(logSeverityLevel(text, number)).toBe(level);
	});

	it("reads the number first in SQL too", () => {
		expect(LOG_LEVEL_SQL.indexOf("SeverityNumber BETWEEN 1 AND 24")).toBeLessThan(LOG_LEVEL_SQL.indexOf("SeverityText"));
	});
});

describe("links between traces and logs", () => {
	it("opens the log explorer on a trace, over a window around it", () => {
		const href = traceLogsHref({ traceId: "abc123", spanId: "def4", around: "2026-10-29T12:00:00.000Z" });
		const url = new URL(href, "https://app.test");
		expect(url.pathname).toBe("/logs");
		expect(url.searchParams.get("logTrace")).toBe("abc123");
		expect(url.searchParams.get("logSpan")).toBe("def4");
		expect(url.searchParams.get("tr")).toBe("CUSTOM");
		expect(new Date(url.searchParams.get("te")!).getTime() - new Date(url.searchParams.get("ts")!).getTime()).toBe(2 * TRACE_LOGS_WINDOW_MS);
	});

	it("falls back to the last day when the moment cannot be read", () => {
		const now = new Date("2026-10-29T12:00:00Z");
		expect(traceLogsWindow("not a date", now)).toEqual({ start: new Date("2026-10-28T12:00:00Z"), end: now });
	});

	it("opens the trace view on a log's span", () => {
		expect(logSpanHref({ spanId: "s 1", traceId: "t1", from: "/telemetry?tab=logs" })).toBe("/telemetry/traces/s%201?from=%2Ftelemetry%3Ftab%3Dlogs&traceId=t1");
	});
});

describe("the explorer's filters through the adapter", () => {
	it("come back as the keys the ClickHouse builders read", () => {
		const query = metricParamsToShield360Query(
			{
				timeLimit,
				selectedConfig: {
					services: ["checkout"],
					severities: ["ERROR", "WARN"],
					environments: ["production", "staging"],
					traceIds: ["aa11"],
					spanIds: ["bb22"],
					search: "  payment failed  ",
					customFilters: [{ attributeType: "LogAttributes", key: "http.route", value: "/pay" }],
				},
			} as any,
			"logs"
		);
		const back = toMetricParams(query).selectedConfig as Record<string, unknown>;
		expect(back.services).toEqual(["checkout"]);
		expect(back.severities).toEqual(["ERROR", "WARN"]);
		expect(back.environments).toEqual(["production", "staging"]);
		expect(back.traceIds).toEqual(["aa11"]);
		expect(back.spanIds).toEqual(["bb22"]);
		expect(back.search).toBe("payment failed");
		// Only the real attribute is an attribute lookup.
		expect(back.customFilters).toEqual([{ attributeType: "LogAttributes", key: "http.route", value: "/pay" }]);
	});

	it("caps the body search", () => {
		const query = metricParamsToShield360Query({ timeLimit, selectedConfig: { search: "x".repeat(1000) } } as any, "logs");
		expect((toMetricParams(query).selectedConfig as { search: string }).search).toHaveLength(MAX_LOG_SEARCH_LENGTH);
	});
});

describe("ClickHouse log queries", () => {
	it("searches the body with a bound parameter, case-insensitive", async () => {
		const hostile = "x') OR 1=1 --";
		await getClickHouseLogs({ timeLimit, limit: 25, offset: 0, selectedConfig: { search: hostile } } as any);
		for (const [call] of collector.mock.calls) {
			expect(call.query).toContain("positionCaseInsensitiveUTF8(Body, {logSearch:String}) > 0");
			expect(call.query).not.toContain("OR 1=1");
			expect(call.query_params).toEqual({ logSearch: hostile });
		}
		expect(collector).toHaveBeenCalledTimes(2); // count and page
	});

	it("binds the search in the config and summary queries too", async () => {
		await getClickHouseLogsConfig({ timeLimit, selectedConfig: { search: "boom" } } as any);
		await getSignalSummary({ timeLimit, selectedConfig: { search: "boom" } } as any, "logs");
		for (const [call] of collector.mock.calls) expect(call.query_params).toEqual({ logSearch: "boom" });
	});

	it("sends no parameters when nothing is searched", async () => {
		await getClickHouseLogs({ timeLimit, limit: 25, offset: 0, selectedConfig: {} } as any);
		for (const [call] of collector.mock.calls) {
			expect(call.query_params).toBeUndefined();
			expect(call.query).not.toContain("logSearch");
		}
	});

	it("lists the environments for the explorer's filter", async () => {
		await getClickHouseLogsConfig({ timeLimit, selectedConfig: {} } as any);
		expect(collector.mock.calls[0][0].query).toContain("AS environments");
	});

	it("matches nothing for a trace id that is not one", async () => {
		await getClickHouseLogs({ timeLimit, limit: 25, offset: 0, selectedConfig: { traceIds: ["'; DROP"] } } as any);
		expect(collector.mock.calls[0][0].query).toContain("0 = 1");
		expect(collector.mock.calls[0][0].query).not.toContain("DROP");
	});
});

describe("the logs read facade", () => {
	const row = (n: number) => ({ timestamp: `2026-10-28T00:00:0${n}Z`, body: `log ${n}`, logAttributes: {}, resourceAttributes: {}, sourceRowId: String(n) });

	it("keeps the page an adapter already paged (the second page is not empty)", async () => {
		mockAdapter.listLogs.mockResolvedValue({ rows: [row(1), row(2)], meta: { rowsScanned: 27 } });
		const result = await getLogs({ timeLimit, limit: 25, offset: 25, selectedConfig: {} } as any);
		expect(result.records).toHaveLength(2);
		expect(result.total).toBe(27);
	});

	it("pages a source that ignored paging", async () => {
		mockAdapter.listLogs.mockResolvedValue({ rows: Array.from({ length: 30 }, (_, i) => row(i % 10)), meta: {} });
		const result = await getLogs({ timeLimit, limit: 10, offset: 10, selectedConfig: {} } as any);
		expect(result.records).toHaveLength(10);
	});

	it("gives the explorer services, severities and environments", async () => {
		mockAdapter.distinctValues.mockImplementation(async (key: string) =>
			key === "service.name" ? ["api"] : key === "severity" ? ["ERROR"] : key === "deployment.environment" ? ["production"] : []
		);
		const result = await getLogsConfig({ timeLimit, selectedConfig: {} } as any);
		expect(result.data).toEqual([{ services: ["api"], severities: ["ERROR"], environments: ["production"], logSources: [...LOG_SOURCES], totalRows: 0 }]);
	});

	it("keeps the other values when one cannot be read", async () => {
		mockAdapter.distinctValues.mockImplementation(async (key: string) => {
			if (key === "severity") throw new Error("no");
			return key === "service.name" ? ["api"] : [];
		});
		const result = await getLogsConfig({ timeLimit, selectedConfig: {} } as any);
		expect(result.data?.[0]).toMatchObject({ services: ["api"], severities: [], environments: [] });
	});
});

describe("looking up one log", () => {
	it("reads only the range around the list's timestamp, in the row's service and trace, all bound", async () => {
		const service = "checkout'); DROP TABLE otel_logs; --";
		await getClickHouseLog("9244771789095869", "cfg_a", { aroundTimestamp: "2026-10-29 11:58:00.000000000", serviceName: service, traceId: "ab12" });
		const [call, , config] = collector.mock.calls[0];
		expect(config).toBe("cfg_a");
		expect(call.query).toContain("TimestampTime >= toDateTime(parseDateTime64BestEffort({logAt:String}, 9)) - {logWindow:UInt32}");
		expect(call.query).toContain("ServiceName = {logService:String}");
		expect(call.query).toContain("TraceId = {logTrace:String}");
		expect(call.query).not.toContain("DROP");
		expect(call.query_params).toEqual({ logAt: "2026-10-29 11:58:00.000000000", logWindow: LOG_LOOKUP_WINDOW_SECONDS, logService: service, logTrace: "ab12" });
	});

	it("ignores a hint that is not a timestamp or a trace id, and keeps the plain lookup", async () => {
		await getClickHouseLog("1", undefined, { aroundTimestamp: "now'); DROP", traceId: "nope" });
		const [call] = collector.mock.calls[0];
		expect(call.query).not.toContain("TimestampTime");
		expect(call.query).not.toContain("TraceId =");
		expect(call.query_params).toBeUndefined();
	});

	it.each([
		["2026-10-29 11:58:00.123456789", "2026-10-29 11:58:00.123456789"],
		["2026-10-29T11:58:00Z", "2026-10-29T11:58:00Z"],
		["1793275080000", "2026-10-29T11:58:00.000Z"],
		["yesterday", null],
		["2026-10-29 11:58:00; DROP", null],
	])("reads %p as %p", (value, expected) => {
		expect(logTimestampHint(value)).toBe(expected);
	});

	it("carries the hints on every link to a log", () => {
		const href = logDetailHref("123", { Timestamp: "2026-10-29 11:58:00.000000000", ServiceName: "api", TraceId: "ab12" }, "/telemetry?tab=logs");
		const url = new URL(href, "https://app.test");
		expect(url.pathname).toBe("/telemetry/logs/123");
		expect(Object.fromEntries(url.searchParams)).toEqual({ from: "/telemetry?tab=logs", ts: "2026-10-29 11:58:00.000000000", svc: "api", trace: "ab12" });
	});
});
