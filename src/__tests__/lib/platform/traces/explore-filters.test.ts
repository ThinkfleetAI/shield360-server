jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })),
	scopedWhere: (_scope: unknown, where?: string) => (where ? `(1 = 1) AND (${where})` : "1 = 1"),
	queryScopedTracesSql: jest.fn(),
}));

import { getFilterWhereCondition } from "@/helpers/server/platform";
import { metricParamsToShield360Query, toMetricParams } from "@/lib/platform/connectors/datasource/clickhouse/query-map";
import { dimensionWhere } from "@/lib/platform/telemetry/trace-rollups/plan";
import { cleanDuration, statusCodesFor } from "@/lib/platform/traces/explore-filters";
import { getTraceFacets } from "@/lib/platform/traces/facets";
import { queryScopedTracesSql } from "@/lib/platform/traces/clickhouse-read";

// SHIELD: traces explorer — status and duration filters, end to end through the
// query layer, and the facets on a real ClickHouse when one is given.

const timeLimit = { type: "CUSTOM", start: "2026-11-02T00:00:00.000Z", end: "2026-11-03T00:00:00.000Z" };

describe("trace status and duration filters", () => {
	it("keeps the old default without a choice, and follows the choice when made", () => {
		expect(getFilterWhereCondition({ timeLimit, selectedConfig: {} } as any, true)).toContain("StatusCode IN ('STATUS_CODE_OK'");
		const errors = getFilterWhereCondition({ timeLimit, selectedConfig: { statuses: ["error"] } } as any, true);
		expect(errors).toContain("'STATUS_CODE_ERROR'");
		expect(errors).not.toContain("'STATUS_CODE_OK'");
		const both = getFilterWhereCondition({ timeLimit, selectedConfig: { statuses: ["ok", "error"] } } as any, true);
		expect(both).toContain("'STATUS_CODE_OK'");
		expect(both).toContain("'STATUS_CODE_ERROR'");
		// The Exceptions view's own statusCode wins over a choice.
		expect(getFilterWhereCondition({ timeLimit, statusCode: ["Error"], selectedConfig: { statuses: ["ok"] } } as any, true)).toContain("StatusCode IN ('Error')");
	});

	it("bounds the duration in nanoseconds, and ignores bad bounds", () => {
		const where = getFilterWhereCondition({ timeLimit, selectedConfig: { durationMs: { minMs: 500, maxMs: 2000 } } } as any, true);
		expect(where).toContain("Duration >= 500000000");
		expect(where).toContain("Duration <= 2000000000");
		expect(cleanDuration({ minMs: -1 })).toBeNull();
		expect(cleanDuration({ minMs: "abc" })).toBeNull();
		expect(cleanDuration({ minMs: 9, maxMs: 3 })).toEqual({ minMs: 3, maxMs: 9 });
		expect(statusCodesFor(["nope"])).toBeUndefined();
	});

	it("survives the data-source round trip and keeps the rollups out", () => {
		const params = { timeLimit, selectedConfig: { statuses: ["error"], durationMs: { minMs: 500 } } } as any;
		const back = toMetricParams(metricParamsToShield360Query(params, "traces"));
		expect(back.selectedConfig).toMatchObject({ statuses: ["error"], durationMs: { minMs: 500 } });
		expect((back as any).statusCode).toBeUndefined();
		// The rollups hold no status or duration: the planner must refuse.
		expect(dimensionWhere({ selectedConfig: back.selectedConfig } as any)).toBeNull();
		// An Exceptions-style status code list still round-trips as codes.
		const codes = toMetricParams(metricParamsToShield360Query({ timeLimit, statusCode: ["STATUS_CODE_ERROR"], selectedConfig: {} } as any, "traces"));
		expect((codes as any).statusCode).toEqual(["STATUS_CODE_ERROR"]);
	});
});

const CLICKHOUSE = process.env.CLICKHOUSE_TEST_URL;
(CLICKHOUSE ? describe : describe.skip)("trace facets on ClickHouse", () => {
	const exec = async (sql: string) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		const res = await fetch(url, { method: "POST", body: sql });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? JSON.parse(text).data : [];
	};

	beforeAll(async () => {
		await exec("DROP TABLE IF EXISTS otel_traces");
		await exec(`CREATE TABLE otel_traces (
			Timestamp DateTime64(9), TraceId String, SpanId String, ParentSpanId String, SpanName LowCardinality(String), SpanKind LowCardinality(String),
			ServiceName LowCardinality(String), ResourceAttributes Map(LowCardinality(String), String), SpanAttributes Map(LowCardinality(String), String),
			Duration UInt64, StatusCode LowCardinality(String)
		) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`);
		const rows: string[] = [];
		for (let i = 0; i < 10; i++) {
			const status = i < 3 ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK";
			const code = i < 3 ? "500" : "200";
			rows.push(`('2026-11-02 12:00:0${i}', 't${i}', 's${i}', '', 'GET /orders/{id}', 'SPAN_KIND_SERVER', 'orders', {}, {'http.response.status_code':'${code}','http.route':'/orders/{id}'}, ${(i + 1) * 100_000_000}, '${status}')`);
		}
		await exec(`INSERT INTO otel_traces VALUES ${rows.join(",")}`);
		(queryScopedTracesSql as jest.Mock).mockImplementation(async (sql: string) => ({ err: null, data: await exec(sql) }));
	});

	it("counts facets over the list's filters and status over every status", async () => {
		const result = await getTraceFacets({ timeLimit, selectedConfig: { services: ["orders"] } } as any);
		// The list shows OK spans by default: 7 of them.
		expect(result.facets.service).toEqual([{ value: "orders", count: 7 }]);
		expect(result.facets.http_status).toEqual([{ value: "200", count: 7 }]);
		// The status facet counts both.
		expect(result.facets.status).toEqual(expect.arrayContaining([{ value: "ok", count: 7 }, { value: "error", count: 3 }]));
		expect(result.duration.max).toBe(1000);

		const slow = await getTraceFacets({ timeLimit, selectedConfig: { statuses: ["ok", "error"], durationMs: { minMs: 800 } } } as any);
		expect(slow.facets.operation).toEqual([{ value: "GET /orders/{id}", count: 3 }]);
	});
});
