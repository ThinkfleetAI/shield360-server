const mockConnectorDataCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: (...args: unknown[]) => mockConnectorDataCollector(...args),
}));

import {
	DEFAULT_RAW_RETENTION_MS,
	__clearRawRetentionCache,
	knownRawRetentionMs,
	parseDeleteTtlMs,
	rawRetentionMs,
} from "@/lib/platform/otlp/retention";
import { otelTableQueries } from "@/lib/platform/otlp/schema";
import {
	clampQueryToSource,
	queryBudgetForSource,
} from "@/lib/platform/connectors/datasource/http/limits";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("parseDeleteTtlMs", () => {
	it("reads the exporter's TTL as ClickHouse reports it", () => {
		expect(
			parseDeleteTtlMs(
				"MergeTree PARTITION BY toDate(Timestamp) ORDER BY (ServiceName, SpanName, toDateTime(Timestamp)) TTL toDateTime(Timestamp) + toIntervalHour(730) SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1"
			)
		).toBe(730 * HOUR);
	});

	it("reads the TTL as written in DDL", () => {
		const traces = otelTableQueries(48)[0];
		expect(parseDeleteTtlMs(traces)).toBe(48 * HOUR);
		expect(parseDeleteTtlMs("MergeTree ORDER BY a TTL a + INTERVAL 90 DAY DELETE")).toBe(90 * DAY);
	});

	it("takes the shortest delete rule and ignores moves", () => {
		expect(
			parseDeleteTtlMs(
				"MergeTree ORDER BY a TTL a + toIntervalDay(30), a + toIntervalDay(1) TO DISK 'cold', a + toIntervalDay(60) SETTINGS index_granularity = 8192"
			)
		).toBe(30 * DAY);
	});

	it("is undefined without a TTL", () => {
		expect(parseDeleteTtlMs("MergeTree ORDER BY a SETTINGS index_granularity = 8192")).toBeUndefined();
		expect(parseDeleteTtlMs("")).toBeUndefined();
		expect(parseDeleteTtlMs(undefined)).toBeUndefined();
	});
});

describe("rawRetentionMs", () => {
	beforeEach(() => {
		__clearRawRetentionCache();
		mockConnectorDataCollector.mockReset();
	});

	it("reads each signal's retention from its tables", async () => {
		mockConnectorDataCollector.mockResolvedValue({
			err: null,
			data: [
				{ name: "otel_traces", engine_full: "MergeTree TTL toDateTime(Timestamp) + toIntervalHour(730) SETTINGS x = 1" },
				{ name: "otel_logs", engine_full: "MergeTree ORDER BY a" },
				{ name: "otel_metrics_sum", engine_full: "MergeTree TTL toDateTime(TimeUnix) + toIntervalDay(90)" },
				{ name: "otel_metrics_gauge", engine_full: "MergeTree TTL toDateTime(TimeUnix) + toIntervalDay(14)" },
			],
		});

		await expect(rawRetentionMs("db-1")).resolves.toEqual({
			traces: 730 * HOUR,
			// No TTL: kept indefinitely.
			logs: null,
			// The shortest of the metric tables.
			metrics: 14 * DAY,
		});
		expect(mockConnectorDataCollector).toHaveBeenCalledWith(
			{ query: expect.stringContaining("FROM system.tables WHERE database = currentDatabase()") },
			"query",
			"db-1"
		);
		expect(knownRawRetentionMs("traces", "db-1")).toBe(730 * HOUR);
	});

	it("reads once per database and caches", async () => {
		mockConnectorDataCollector.mockResolvedValue({ err: null, data: [] });
		await rawRetentionMs("db-1");
		await rawRetentionMs("db-1");
		expect(mockConnectorDataCollector).toHaveBeenCalledTimes(1);
		await rawRetentionMs("db-2");
		expect(mockConnectorDataCollector).toHaveBeenCalledTimes(2);
	});

	it("falls back to the configured TTL when the tables cannot be read", async () => {
		mockConnectorDataCollector.mockResolvedValue({ err: "no access", data: [] });
		await expect(rawRetentionMs("db-1")).resolves.toEqual({
			traces: DEFAULT_RAW_RETENTION_MS,
			logs: DEFAULT_RAW_RETENTION_MS,
			metrics: DEFAULT_RAW_RETENTION_MS,
		});
		mockConnectorDataCollector.mockRejectedValue(new Error("down"));
		__clearRawRetentionCache();
		await expect(rawRetentionMs("db-1")).resolves.toMatchObject({ traces: DEFAULT_RAW_RETENTION_MS });
		expect(knownRawRetentionMs("traces", "db-unread")).toBeUndefined();
	});

	it("defaults to the collector's 730 hours", () => {
		expect(DEFAULT_RAW_RETENTION_MS).toBe(730 * HOUR);
	});
});

describe("query budget from retention", () => {
	const query = {
		signal: "traces" as const,
		timeRange: {
			start: new Date("2026-07-15T00:00:00.000Z"),
			end: new Date("2026-10-13T00:00:00.000Z"),
		},
	};

	it("clamps a native source to what it retains, not the 30-day default", () => {
		const source = { capabilities: () => ({ retentionMs: 730 * HOUR }) };
		expect(queryBudgetForSource(source).maxRangeMs).toBe(730 * HOUR);
		const { query: clamped, clamped: fields } = clampQueryToSource(source, query as any);
		expect(clamped.timeRange.start).toEqual(new Date(query.timeRange.end.getTime() - 730 * HOUR));
		expect(fields).toEqual(["timeRange"]);
	});

	it("still honors an explicit query range cap", () => {
		const source = {
			capabilities: () => ({ retentionMs: 730 * HOUR, maxTimeRangeMs: 7 * DAY }),
		};
		expect(queryBudgetForSource(source).maxRangeMs).toBe(7 * DAY);
	});

	it("keeps the default budget for a source that does not say", () => {
		expect(queryBudgetForSource({ capabilities: () => ({}) }).maxRangeMs).toBe(30 * DAY);
	});
});
