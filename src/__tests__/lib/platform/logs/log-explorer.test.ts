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

import { dataCollector } from "@/lib/platform/common";
import { getLogFacets, getLogLevelSeries, getLogPatterns } from "@/lib/platform/observability";

const mocked = dataCollector as jest.Mock;
const params = {
	timeLimit: { type: "24H", start: "2026-05-15T00:00:00.000Z", end: "2026-05-16T00:00:00.000Z" },
	selectedConfig: { serviceNames: ["demo-worker"], search: "order", severities: ["ERROR"] },
};

const sent = (): { query: string; query_params?: Record<string, unknown> }[] => mocked.mock.calls.map((c) => c[0]);

beforeEach(() => mocked.mockReset());

describe("log explorer queries", () => {
	it("counts each facet and the commonest log fields over the list's filters", async () => {
		mocked
			.mockResolvedValueOnce({ data: [{ facet: "severity", value: "error", count: 3 }, { facet: "host", value: "pod-1", count: 3 }], err: null })
			.mockResolvedValueOnce({ data: [{ key: "requestId", value: "r-1", count: 2 }], err: null });
		const result = await getLogFacets(params as any);
		expect(result).toEqual({
			err: null,
			facets: { severity: [{ value: "error", count: 3 }], host: [{ value: "pod-1", count: 3 }] },
			fields: { requestId: [{ value: "r-1", count: 2 }] },
		});
		const [fixed, fields] = sent();
		for (const q of [fixed, fields]) {
			expect(q.query).toContain("ServiceName IN ('demo-worker')");
			expect(q.query).toContain("lower(SeverityText) IN ('error')");
			// The search is bound, never spliced into the SQL.
			expect(q.query).toContain("positionCaseInsensitiveUTF8(Body, {logSearch:String}) > 0");
			expect(q.query).not.toContain("'order'");
			expect(q.query_params).toEqual({ logSearch: "order" });
		}
		expect(fixed.query).toContain("ResourceAttributes['host.name']");
		expect(fields.query).toContain("LIMIT 10 BY key");
	});

	it("keeps the fixed facets when the field query fails", async () => {
		mocked.mockResolvedValueOnce({ data: [{ facet: "service", value: "a", count: 1 }], err: null }).mockResolvedValueOnce({ data: null, err: "boom" });
		expect((await getLogFacets(params as any)).facets).toEqual({ service: [{ value: "a", count: 1 }] });
	});

	it("reports a facet failure", async () => {
		mocked.mockResolvedValueOnce({ data: null, err: "down" }).mockResolvedValueOnce({ data: [], err: null });
		expect(await getLogFacets(params as any)).toEqual({ err: "down", facets: {}, fields: {} });
	});

	it("buckets volume by level", async () => {
		mocked.mockResolvedValueOnce({ data: [{ label: "10:00", level: "error", count: "4" }], err: null });
		const result = await getLogLevelSeries(params as any);
		expect(result.rows).toEqual([{ label: "10:00", level: "error", count: 4 }]);
		expect(sent()[0].query).toContain("GROUP BY label, level");
	});

	it("groups messages into patterns", async () => {
		mocked.mockResolvedValueOnce({
			data: [{ pattern: "order <n> synced", count: 9, levels: ["info"], example: "order 42 synced", firstSeen: "a", lastSeen: "b", services: ["w"] }],
			err: null,
		});
		const result = await getLogPatterns(params as any);
		expect(result.patterns[0]).toMatchObject({ pattern: "order <n> synced", count: 9, levels: ["info"], services: ["w"] });
		expect(sent()[0].query).toContain("GROUP BY pattern");
	});
});

// The SQL itself, against a real ClickHouse, when one is given:
//   CLICKHOUSE_TEST_URL=http://localhost:18123 npx jest log-explorer
const CLICKHOUSE = process.env.CLICKHOUSE_TEST_URL;
(CLICKHOUSE ? describe : describe.skip)("log explorer SQL on ClickHouse", () => {
	const run = async (sql: string, bound: Record<string, unknown> = {}) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		for (const [k, v] of Object.entries(bound)) url.searchParams.set(`param_${k}`, String(v));
		const res = await fetch(url, { method: "POST", body: sql });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? (JSON.parse(text).data as Record<string, unknown>[]) : [];
	};

	beforeAll(async () => {
		await run("DROP TABLE IF EXISTS otel_logs");
		await run(`CREATE TABLE otel_logs (
			Timestamp DateTime64(9), TraceId String, SpanId String, SeverityText LowCardinality(String), SeverityNumber UInt8, ServiceName LowCardinality(String),
			Body String, ResourceAttributes Map(LowCardinality(String), String), LogAttributes Map(LowCardinality(String), String)
		) ENGINE = MergeTree ORDER BY Timestamp`);
		await run(`INSERT INTO otel_logs VALUES
			('2026-05-15 10:00:00', '', '', 'INFO', 9, 'demo-worker', 'order 42 synced for "Acme" id 3f2b1c4d-1111-2222-3333-444455556666', {'host.name':'pod-1'}, {'requestId':'r-1','orderId':'42'}),
			('2026-05-15 10:01:00', '', '', 'INFO', 9, 'demo-worker', 'order 77 synced for "Globex" id 9a8b7c6d-1111-2222-3333-444455556666', {'host.name':'pod-2'}, {'requestId':'r-2','orderId':'77'}),
			('2026-05-15 10:02:00', '', '', 'ERROR', 17, 'demo-worker', 'order 9 failed: timeout after 3000ms (a@b.co)', {'host.name':'pod-1'}, {'requestId':'r-3'})`);
	});

	it("runs the facet, level and pattern queries", async () => {
		const p = { ...params, selectedConfig: { serviceNames: ["demo-worker"], search: "order" } };
		mocked.mockImplementation(async (body: { query: string; query_params?: Record<string, unknown> }) => ({ data: await run(body.query, body.query_params), err: null }));

		const facets = await getLogFacets(p as any);
		expect(facets.facets.severity).toEqual(expect.arrayContaining([{ value: "info", count: 2 }, { value: "error", count: 1 }]));
		expect(facets.facets.host).toEqual(expect.arrayContaining([{ value: "pod-1", count: 2 }]));
		expect(facets.fields.requestId).toHaveLength(3);

		const levels = await getLogLevelSeries(p as any);
		expect(levels.rows.reduce((n, r) => n + r.count, 0)).toBe(3);

		const patterns = await getLogPatterns(p as any);
		const synced = patterns.patterns.find((x) => x.count === 2);
		expect(synced?.pattern).toBe('order <n> synced for "…" id <uuid>');
		expect(patterns.patterns.find((x) => x.levels.includes("error"))?.pattern).toBe("order <n> failed: timeout after <n>ms (<email>)");
	});
});
