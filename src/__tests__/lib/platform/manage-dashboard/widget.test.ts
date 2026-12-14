jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(),
}));
jest.mock("@/lib/platform/manage-dashboard/table-details", () => ({
	SHIELD360_WIDGET_TABLE_NAME: "shield360_widgets",
	SHIELD360_BOARD_WIDGET_TABLE_NAME: "shield360_board_widgets",
}));
jest.mock("@/constants/messages", () => ({
	__esModule: true,
	default: jest.fn(() => ({
		...jest.requireActual("@/constants/messages/en"),
		WIDGET_FETCH_FAILED: "Widget fetch failed",
		WIDGET_RUN_FAILED: "Widget run failed",
		WIDGET_STRUCTURED_QUERY_FAILED: "Structured widget query failed.",
		WIDGET_NO_STRUCTURED_QUERY: "No structured query.",
		WIDGET_RAW_SQL_SOURCE_ONLY: (source: string) => `raw-sql-only:${source}`,
	})),
}));
const mockResolveDescriptor = jest.fn();
const mockSourceSupportsNativeSql = jest.fn();
const mockGetTelemetryAdapter = jest.fn();
jest.mock("@/lib/telemetry-source", () => ({
	resolveTelemetrySourceDescriptor: (...a: unknown[]) => mockResolveDescriptor(...a),
	sourceSupportsNativeSql: (...a: unknown[]) => mockSourceSupportsNativeSql(...a),
	getTelemetryAdapter: (...a: unknown[]) => mockGetTelemetryAdapter(...a),
}));
jest.mock("@/lib/platform/coding-agents/source", () => ({
	isCodingAgentClickHouseSql: () => false,
	resolveCodingAgentsClickHouseDbConfigId: jest.fn(),
}));
const mockTraceReadScope = jest.fn(async (dbConfigId?: string) => ({
	table: dbConfigId ? "shield360.otel_traces" : "otel_traces",
	where: dbConfigId ? "ResourceAttributes['shield360.collector.id'] IN ('collector-1')" : "1 = 1",
	queryDatabaseConfigId: dbConfigId ? "platform-db" : undefined,
}));
const mockQueryScopedTracesSql = jest.fn(
	async (query: string, scope: any, dbConfigId?: string, options?: Record<string, unknown>) => {
		const { dataCollector } = jest.requireMock("@/lib/platform/common");
		return dataCollector(
			{ query, enable_readonly: true, ...(options || {}) },
			"query",
			scope?.queryDatabaseConfigId || dbConfigId
		);
	}
);
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: (dbConfigId?: string) => mockTraceReadScope(dbConfigId),
	scopeLegacyOtelTracesSql: jest.requireActual(
		"@/lib/platform/traces/sql-scope"
	).scopeLegacyOtelTracesSql,
	queryScopedTracesSql: (
		query: string,
		scope: unknown,
		dbConfigId?: string,
		options?: Record<string, unknown>
	) => mockQueryScopedTracesSql(query, scope, dbConfigId, options),
}));
jest.mock("@/utils/sanitizer", () => ({
	__esModule: true,
	default: {
		sanitizeValue: jest.fn((value: string) => value),
	},
}));
jest.mock("@/helpers/server/widget", () => {
	const escapeClickHouseTestString = (value: string) =>
		JSON.stringify(value).slice(1, -1).split("'").join("\\'");

	return {
		normalizeWidgetToClient: jest.fn((widget: any) => ({
			...widget,
			config:
				typeof widget?.config === "string"
					? JSON.parse(widget.config)
					: widget?.config,
		})),
		sanitizeWidget: jest.fn((widget: any) => widget),
		escapeSingleQuotes: jest.fn(escapeClickHouseTestString),
	};
});

import { runWidgetQuery } from "@/lib/platform/manage-dashboard/widget";
import { dataCollector } from "@/lib/platform/common";
import { escapeSingleQuotes } from "@/helpers/server/widget";

beforeEach(() => {
	jest.clearAllMocks();
	(dataCollector as jest.Mock).mockResolvedValue({ data: [], err: null });
	mockResolveDescriptor.mockResolvedValue({
		type: "clickhouse",
		name: "Built-in",
		isBuiltIn: true,
	});
	mockSourceSupportsNativeSql.mockReturnValue(true);
});

describe("runWidgetQuery", () => {
	it("blocks non-SELECT user queries", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
			err: null,
		});

		const result = await runWidgetQuery("w1", {
			userQuery: "DROP TABLE otel_traces",
			filter: {} as any,
		});

		expect(result).toEqual({ err: "Only SELECT queries are allowed" });
		expect(dataCollector).toHaveBeenCalledTimes(1);
	});

	it("blocks dangerous ClickHouse functions in user queries", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
			err: null,
		});

		const result = await runWidgetQuery("w1", {
			userQuery: "SELECT * FROM url('https://example.com')",
			filter: {} as any,
		});

		expect(result).toEqual({ err: "Query contains disallowed functions" });
		expect(dataCollector).toHaveBeenCalledTimes(1);
	});

	it("binds filter values used as table names instead of pasting them", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
			err: null,
		});

		await runWidgetQuery("w1", {
			userQuery: "SELECT * FROM {{filter.tbl}}",
			filter: { tbl: "system.users" } as any,
		});

		// A String parameter in a table position is a ClickHouse error, never
		// a table name: the value cannot name system.users.
		expect(dataCollector).toHaveBeenLastCalledWith(
			{
				query: "SELECT * FROM {shield360_f0:String}",
				enable_readonly: true,
				query_params: { shield360_f0: "system.users" },
			},
			"query",
			undefined
		);
	});

	it("rejects information_schema table access", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
			err: null,
		});

		const result = await runWidgetQuery("w1", {
			userQuery: "SELECT * FROM information_schema.schemata",
			filter: {} as any,
		});

		expect(result).toEqual({
			err: "Access to information_schema tables is not allowed",
		});
		expect(dataCollector).toHaveBeenCalledTimes(1);
	});

	it("validates the rendered query after Mustache expansion", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
			err: null,
		});

		await runWidgetQuery("w1", {
			userQuery: "SELECT * FROM {{filter.prefix}}{{filter.suffix}}",
			filter: { prefix: "syst", suffix: "em.users" } as any,
		});

		const executed = (dataCollector as jest.Mock).mock.calls[1][0];
		expect(executed.query).toBe(
			"SELECT * FROM {shield360_f0:String}{shield360_f1:String}"
		);
		expect(executed.query).not.toContain("syst");
	});

	it("runs allowed SELECT user queries in readonly mode", async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [{ count: 1 }], err: null });

		const result = await runWidgetQuery("w1", {
			userQuery: "SELECT count() FROM otel_traces",
			filter: {} as any,
		});

		expect(result).toEqual({ data: [{ count: 1 }] });
		expect(dataCollector).toHaveBeenLastCalledWith(
			expect.objectContaining({
				query: "SELECT count() FROM otel_traces ",
				enable_readonly: true,
				clickhouse_settings: expect.objectContaining({ readonly: "1" }),
			}),
			"query",
			undefined
		);
	});

	it("allows attribute keys whose names embed blocklisted keywords", async () => {
		// `gen_ai.system` is a data key, not the SYSTEM command. The
		// `system` substring is word-bounded by `.` and `'`, so a naive
		// keyword scan would wrongly reject this safe SELECT.
		const query =
			"SELECT if(notEmpty(SpanAttributes['gen_ai.provider.name']), SpanAttributes['gen_ai.provider.name'], SpanAttributes['gen_ai.system']) AS provider, COUNT(*) AS count FROM otel_traces GROUP BY provider";
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query }) }],
				err: null,
			})
			.mockResolvedValueOnce({
				data: [{ provider: "openai", count: 5 }],
				err: null,
			});

		const result = await runWidgetQuery("w1", { filter: {} as any });

		expect(result).toEqual({ data: [{ provider: "openai", count: 5 }] });
		expect(dataCollector).toHaveBeenLastCalledWith(
			expect.objectContaining({
				query: query.replace(" GROUP BY", "  GROUP BY"),
				enable_readonly: true,
			}),
			"query",
			undefined
		);
	});

	it("does not flag blocklisted keywords that appear only inside string literals", async () => {
		const query =
			"SELECT ServiceName FROM otel_traces WHERE ServiceName = 'drop-table-service'";
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [], err: null });

		const result = await runWidgetQuery("w1", { filter: {} as any });

		expect(result).toEqual({ data: [] });
	});

	it("strips literals with backslash and doubled-quote escapes without ReDoS", async () => {
		// Pathological closed literal that previously triggered CodeQL
		// js/redos on /'(?:\\.|''|[^'])*'/. Must complete in linear time.
		const evilLiteral = "'" + "\\&".repeat(40) + "'";
		const query = `SELECT 1 WHERE x = ${evilLiteral} OR y = 'it''s fine' OR z = 'a\\'b'`;
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [{ ok: 1 }], err: null });

		const started = Date.now();
		const result = await runWidgetQuery("w1", {
			userQuery: query,
			filter: {} as any,
		});
		expect(Date.now() - started).toBeLessThan(500);
		expect(result).toEqual({ data: [{ ok: 1 }] });
	});

	it("still sees keywords when a string literal is left unclosed", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
			err: null,
		});

		const result = await runWidgetQuery("w1", {
			userQuery: "SELECT 1 WHERE x = 'unclosed DROP TABLE otel_traces",
			filter: {} as any,
		});

		expect(result).toEqual({ err: "The query has an unterminated quote or comment." });
		expect(dataCollector).toHaveBeenCalledTimes(1);
	});

	it("still blocks real SYSTEM commands outside string literals", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
			err: null,
		});

		const result = await runWidgetQuery("w1", {
			userQuery: "SELECT 1 FROM otel_traces WHERE x = 'ok'; SYSTEM RELOAD DICTIONARIES",
			filter: {} as any,
		});

		expect(result).toEqual({ err: "Only one SQL statement can run at a time." });
		expect(dataCollector).toHaveBeenCalledTimes(1);
	});

	it("interpolates {{filter.*}} placeholders without a template engine", async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [{ n: 1 }], err: null });

		const result = await runWidgetQuery("w1", {
			userQuery:
				"SELECT 1 WHERE ts >= '{{filter.timeLimit.start}}' AND env = '{{filter.env}}'",
			filter: {
				timeLimit: { start: "2024-01-01", end: "2024-01-02" },
				env: "prod",
			} as any,
		});

		expect(result).toEqual({ data: [{ n: 1 }] });
		expect(dataCollector).toHaveBeenLastCalledWith(
			{
				query:
					"SELECT 1 WHERE ts >= {shield360_f0:String} AND env = {shield360_f1:String}",
				enable_readonly: true,
				query_params: { shield360_f0: "2024-01-01", shield360_f1: "prod" },
			},
			"query",
			undefined
		);
	});

	it("expands {{#filter.*}} sections without a template engine", async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [{ n: 1 }], err: null });

		const result = await runWidgetQuery("w1", {
			userQuery:
				"SELECT 1 WHERE 1=1 {{#filter.vendor}}AND vendor = '{{filter.vendor}}'{{/filter.vendor}} {{#filter.user}}AND user = '{{filter.user}}'{{/filter.user}}",
			filter: { vendor: "cursor" } as any,
		});

		expect(result).toEqual({ data: [{ n: 1 }] });
		expect(dataCollector).toHaveBeenLastCalledWith(
			{
				query: "SELECT 1 WHERE 1=1 AND vendor = {shield360_f0:String}",
				enable_readonly: true,
				query_params: { shield360_f0: "cursor" },
			},
			"query",
			undefined
		);
	});

	it("drops {{#filter.*}} sections when the filter value is empty", async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [], err: null });

		await runWidgetQuery("w1", {
			userQuery:
				"SELECT 1 WHERE 1=1 {{#filter.vendor}}AND vendor = '{{filter.vendor}}'{{/filter.vendor}}",
			filter: {} as any,
		});

		expect(dataCollector).toHaveBeenLastCalledWith(
			{
				query: "SELECT 1 WHERE 1=1",
				enable_readonly: true,
			},
			"query",
			undefined
		);
	});

	it("ignores non-filter mustache-like tags so they cannot run as code", async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [], err: null });

		const result = await runWidgetQuery("w1", {
			userQuery: "SELECT '{{#evil}}{{/evil}}' AS x, '{{filter.ok}}' AS y",
			filter: { ok: "safe" } as any,
		});

		expect(result).toEqual({ data: [] });
		expect(dataCollector).toHaveBeenLastCalledWith(
			{
				query: "SELECT '{{#evil}}{{/evil}}' AS x, {shield360_f0:String} AS y",
				enable_readonly: true,
				query_params: { shield360_f0: "safe" },
			},
			"query",
			undefined
		);
	});

	it("refuses the otel_traces-in-a-literal SETTINGS override before any path runs it", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
			err: null,
		});

		const result = await runWidgetQuery("w1", {
			userQuery:
				"SELECT count() FROM numbers(1e15) WHERE 'otel_traces'!='' SETTINGS max_execution_time=0, max_memory_usage=0",
			filter: {} as any,
		});

		expect(result.err).toBeDefined();
		expect(dataCollector).toHaveBeenCalledTimes(1);
		expect(mockQueryScopedTracesSql).not.toHaveBeenCalled();
	});

	it("does not send SQL that only mentions otel_traces in a literal or comment down the direct path", async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [], err: null });

		await runWidgetQuery("w1", {
			userQuery: "SELECT count() FROM t WHERE 'otel_traces' != '' -- otel_traces",
			filter: {} as any,
		});

		expect(mockQueryScopedTracesSql).not.toHaveBeenCalled();
		expect(dataCollector).toHaveBeenLastCalledWith(
			{
				query: "SELECT count() FROM t WHERE 'otel_traces' != '' -- otel_traces",
				enable_readonly: true,
			},
			"query",
			undefined
		);
	});

	it("runs otel_traces SQL on the direct client read-only, bounded and cancellable", async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query: "SELECT 1" }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [{ c: 1 }], err: null });
		const controller = new AbortController();

		await runWidgetQuery("w1", {
			userQuery:
				"SELECT count() AS c FROM otel_traces WHERE Timestamp >= parseDateTimeBestEffort('{{filter.timeLimit.start}}')",
			filter: { timeLimit: { start: "2026-07-01" } } as any,
			abortSignal: controller.signal,
		});

		expect(mockQueryScopedTracesSql).toHaveBeenCalledTimes(1);
		const options = mockQueryScopedTracesSql.mock.calls[0][3] as Record<string, any>;
		expect(options.clickhouse_settings).toEqual(
			expect.objectContaining({
				readonly: "1",
				max_execution_time: expect.any(Number),
				max_rows_to_read: expect.any(String),
				max_result_rows: expect.any(String),
				max_memory_usage: expect.any(String),
				cancel_http_readonly_queries_on_client_close: 1,
			})
		);
		expect(options.query_params).toEqual({ shield360_f0: "2026-07-01" });
		expect(options.abort_signal).toBe(controller.signal);
	});

	it("binds an injection payload in a saved widget's time filter instead of running it", async () => {
		const saved =
			"WITH parseDateTimeBestEffort('{{filter.timeLimit.start}}') AS start_time SELECT count() FROM shield360_evaluation WHERE created_at >= start_time";
		const payload =
			"x') AS s, (SELECT count() FROM numbers(1e12)) AS b, parseDateTimeBestEffort('x";
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [{ id: "w1", config: JSON.stringify({ query: saved }) }],
				err: null,
			})
			.mockResolvedValueOnce({ data: [], err: null });

		await runWidgetQuery("w1", {
			filter: { timeLimit: { start: payload } } as any,
		});

		const executed = (dataCollector as jest.Mock).mock.calls[1][0];
		expect(executed.query).toBe(
			"WITH parseDateTimeBestEffort({shield360_f0:String}) AS start_time SELECT count() FROM shield360_evaluation WHERE created_at >= start_time"
		);
		expect(executed.query).not.toContain("numbers");
		expect(executed.query_params).toEqual({ shield360_f0: payload });
	});

	it("mock escapeSingleQuotes escapes backslashes before quotes", () => {
		expect(escapeSingleQuotes("a\\b'c")).toBe("a\\\\b\\'c");
	});
});

describe("runWidgetQuery source routing", () => {
	it("rejects raw SQL on an external source", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [
				{
					id: "w1",
					config: JSON.stringify({
						query: "SELECT name FROM system.tables",
						sourceId: "src-dd",
					}),
				},
			],
			err: null,
		});
		mockResolveDescriptor.mockResolvedValue({ type: "datadog", name: "Prod DD" });
		mockSourceSupportsNativeSql.mockReturnValue(false);

		const result = await runWidgetQuery("w1", {
			userQuery: "SELECT name FROM system.tables",
			filter: {} as any,
		});

		expect(result).toEqual({ err: "raw-sql-only:Prod DD" });
		// Only the widget fetch hit ClickHouse; no query execution.
		expect(dataCollector).toHaveBeenCalledTimes(1);
	});

	it("executes a structured query against the external adapter", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [
				{
					id: "w1",
					config: JSON.stringify({
						sourceId: "src-tempo",
						structuredQuery: {
							mode: "timeseries",
							query: { signal: "traces" },
						},
					}),
				},
			],
			err: null,
		});
		mockResolveDescriptor.mockResolvedValue({ type: "tempo", name: "Prod Tempo" });
		mockSourceSupportsNativeSql.mockReturnValue(false);
		const spanTimeSeries = jest
			.fn()
			.mockResolvedValue({ fields: [], rows: [{ bucket: "t0", agg0: 5 }] });
		mockGetTelemetryAdapter.mockResolvedValue({
			type: "tempo",
			capabilities: () => ({ serverAggregation: true }),
			spanTimeSeries,
		});

		const result = await runWidgetQuery("w1", {
			filter: { timeLimit: { start: "2026-07-01", end: "2026-07-02" } } as any,
		});

		expect(result).toEqual({ data: [{ bucket: "t0", agg0: 5 }] });
		expect(spanTimeSeries).toHaveBeenCalledTimes(1);
		expect(mockResolveDescriptor).toHaveBeenCalledWith(
			expect.objectContaining({ sourceId: "src-tempo", signal: "traces" })
		);
	});

	it("follows project binding when a signal widget has no sourceId", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [
				{
					id: "w1",
					config: JSON.stringify({
						structuredQuery: {
							mode: "timeseries",
							query: { signal: "traces" },
						},
					}),
				},
			],
			err: null,
		});
		mockResolveDescriptor.mockResolvedValue({ type: "tempo", name: "Prod Tempo" });
		mockSourceSupportsNativeSql.mockReturnValue(false);
		const spanTimeSeries = jest
			.fn()
			.mockResolvedValue({ fields: [], rows: [{ bucket: "t0", agg0: 5 }] });
		mockGetTelemetryAdapter.mockResolvedValue({
			type: "tempo",
			capabilities: () => ({ serverAggregation: true }),
			spanTimeSeries,
		});

		await runWidgetQuery("w1", {
			filter: { timeLimit: { start: "2026-07-01", end: "2026-07-02" } } as any,
		});

		expect(mockResolveDescriptor).toHaveBeenCalledWith(
			expect.objectContaining({ sourceId: null, signal: "traces" })
		);
	});

	it("threads the resolved dbConfigId for a built-in source override", async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({
				data: [
					{
						id: "w1",
						config: JSON.stringify({
							query: "SELECT count() FROM otel_traces",
							sourceId: "src-ch2",
						}),
					},
				],
				err: null,
			})
			.mockResolvedValueOnce({ data: [{ count: 2 }], err: null });
		mockResolveDescriptor.mockResolvedValue({
			type: "clickhouse",
			name: "Other CH",
			dbConfigId: "db-9",
		});
		mockSourceSupportsNativeSql.mockReturnValue(true);

		const result = await runWidgetQuery("w1", { filter: {} as any });

		expect(result).toEqual({ data: [{ count: 2 }] });
		expect(dataCollector).toHaveBeenLastCalledWith(
			expect.objectContaining({
				query: "SELECT count() FROM shield360.otel_traces WHERE (ResourceAttributes['shield360.collector.id'] IN ('collector-1')) ",
				enable_readonly: true,
			}),
			"query",
			"platform-db"
		);
	});

	it("bridges legacy otel_traces SQL to the project external traces source", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({
			data: [
				{
					id: "w1",
					config: JSON.stringify({
						query: `SELECT CAST(countIf(Timestamp >= start_time) AS INTEGER) AS total_request,
							CAST(countIf(Timestamp >= prev_start_time) AS INTEGER) AS total_request_previous
							FROM otel_traces WHERE 1=1`,
					}),
				},
			],
			err: null,
		});
		mockResolveDescriptor.mockResolvedValue({
			type: "tempo",
			name: "Grafana Tempo",
			isBuiltIn: false,
		});
		mockSourceSupportsNativeSql.mockReturnValue(false);
		const aggregateSpans = jest.fn().mockResolvedValue({
			fields: [],
			rows: [{ total_request: 12, count: 12 }],
		});
		mockGetTelemetryAdapter.mockResolvedValue({ aggregateSpans });

		const result = await runWidgetQuery("w1", {
			filter: {
				timeLimit: {
					start: "2026-07-01T00:00:00.000Z",
					end: "2026-07-02T00:00:00.000Z",
				},
				selectedConfig: { serviceNames: ["demo-openai-app"] },
			} as any,
		});

		expect(result.err).toBeUndefined();
		expect(result.data).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					total_request: expect.any(Number),
					total_request_previous: expect.any(Number),
				}),
			])
		);
		// Widget fetch only — no ClickHouse SQL execution for the metric.
		expect(dataCollector).toHaveBeenCalledTimes(1);
		expect(mockGetTelemetryAdapter).toHaveBeenCalled();
	});
});
