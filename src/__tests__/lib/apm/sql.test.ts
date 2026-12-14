import {
	buildDependenciesQuery,
	buildDeploysQuery,
	buildErrorsQuery,
	buildLatencyHistogramQuery,
	buildOperationsQuery,
	buildServiceSeriesQuery,
	buildServicesQuery,
	LIST_MAX_WINDOW_MS,
	SERVICE_MAX_WINDOW_MS,
} from "@/lib/apm/sql";
import { otelTableQueries } from "@/lib/platform/otlp/schema";
import { apdexOf } from "@/lib/apm/shared";

// SHIELD: APM — the queries' shape, then the same queries on a real ClickHouse
// when CLICKHOUSE_TEST_URL is given (npx jest apm/sql with a server on it).

const now = new Date("2026-11-02T12:00:00Z");
const day = { since: new Date(now.getTime() - 86_400_000), until: now };

describe("APM queries", () => {
	it("binds every value a person chose", () => {
		const q = buildOperationsQuery("otel_traces", day, "orders'); DROP TABLE x; --");
		expect(q.sql).not.toContain("DROP TABLE");
		expect(Object.values(q.params)).toContain("orders'); DROP TABLE x; --");
		expect(q.sql).toMatch(/ServiceName = \{p\d+:String\}/);
	});

	it("reads at most a day for the list and counts server or root spans", () => {
		const week = { since: new Date(now.getTime() - 7 * 86_400_000), until: now };
		const q = buildServicesQuery("otel_traces", week);
		const since = Object.values(q.params).find((v) => typeof v === "number" && v > 1e12 && v < now.getTime()) as number;
		expect(now.getTime() - since).toBe(LIST_MAX_WINDOW_MS);
		expect(q.sql).toContain("ParentSpanId = ''");
		expect(q.sql).toMatch(/LIMIT \d+$/);
	});

	it("tells databases from external calls", () => {
		expect(buildDependenciesQuery("t", day, "s", "database").sql).toContain("db.system");
		const ext = buildDependenciesQuery("t", day, "s", "external").sql;
		expect(ext).toContain("SPAN_KIND_CLIENT");
		expect(ext).toContain("server.address");
	});

	// SHIELD: APM — errors, latency spread and deploys on one service's page.
	it("bind the service and read a week at most for errors, latency spread and deploys", () => {
		const month = { since: new Date(now.getTime() - 30 * 86_400_000), until: now };
		for (const q of [buildErrorsQuery("t", month, "x' OR 1=1"), buildLatencyHistogramQuery("t", month, "x' OR 1=1"), buildDeploysQuery("t", month, "x' OR 1=1")]) {
			expect(q.sql).not.toContain("1=1");
			expect(q.sql).toMatch(/ServiceName = \{p\d+:String\}/);
			expect(q.sql).toMatch(/LIMIT \d+$/);
			const since = Object.values(q.params).find((v) => typeof v === "number" && v > 1e12 && v < now.getTime()) as number;
			expect(now.getTime() - since).toBe(SERVICE_MAX_WINDOW_MS);
		}
	});

	it("computes Apdex", () => {
		expect(apdexOf(8, 2, 10)).toBe(0.9);
		expect(apdexOf(0, 0, 0)).toBeNull();
	});
});

const CLICKHOUSE = process.env.CLICKHOUSE_TEST_URL;
(CLICKHOUSE ? describe : describe.skip)("APM queries on ClickHouse", () => {
	const run = async (q: { sql: string; params: Record<string, unknown> }) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		for (const [k, v] of Object.entries(q.params)) url.searchParams.set(`param_${k}`, Array.isArray(v) ? `[${v.map((x) => `'${x}'`).join(",")}]` : String(v));
		const res = await fetch(url, { method: "POST", body: q.sql });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? (JSON.parse(text).data as Record<string, unknown>[]) : [];
	};
	const exec = (sql: string) => run({ sql, params: {} });

	beforeAll(async () => {
		await exec("DROP TABLE IF EXISTS otel_traces");
		await exec(`CREATE TABLE otel_traces (
			Timestamp DateTime64(9), TraceId String, SpanId String, ParentSpanId String, SpanName LowCardinality(String),
			SpanKind LowCardinality(String), ServiceName LowCardinality(String), ResourceAttributes Map(LowCardinality(String), String),
			SpanAttributes Map(LowCardinality(String), String), Duration UInt64, StatusCode LowCardinality(String)
		) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`);
		const rows: string[] = [];
		for (let i = 0; i < 20; i++) {
			const t = `2026-11-02 11:${String(10 + i).padStart(2, "0")}:00`;
			const status = i < 2 ? "Error" : "Unset";
			const dur = (100 + i * 50) * 1_000_000;
			rows.push(`('${t}', 't${i}', 's${i}', '', 'GET /orders/{id}', 'Server', 'orders', {'deployment.environment':'prod'}, {}, ${dur}, '${status}')`);
			rows.push(`('${t}', 't${i}', 'd${i}', 's${i}', 'SELECT orders', 'Client', 'orders', {'deployment.environment':'prod'}, {'db.system':'postgresql'}, 20000000, 'Unset')`);
			rows.push(`('${t}', 't${i}', 'e${i}', 's${i}', 'POST', 'Client', 'orders', {'deployment.environment':'prod'}, {'server.address':'api.stripe.com'}, 80000000, 'Unset')`);
		}
		rows.push(`('2026-11-02 11:30:00', 'w1', 'w1', '', 'sync-catalog', 'Internal', 'worker', {}, {}, 2000000000, 'Unset')`);
		await exec(`INSERT INTO otel_traces VALUES ${rows.join(",")}`);
	});

	it("lists services with volume, errors, latency and Apdex", async () => {
		const rows = await run(buildServicesQuery("otel_traces", day));
		const orders = rows.find((r) => r.service === "orders")!;
		expect(Number(orders.requests)).toBe(20);
		expect(Number(orders.errors)).toBe(2);
		expect(orders.environment).toBe("prod");
		expect((orders.latency as number[]).length).toBe(3);
		// Root spans count as requests too: the worker's job.
		const worker = rows.find((r) => r.service === "worker")!;
		expect(Number(worker.requests)).toBe(1);
		expect(worker.environment).toBe("default");
		expect(Number(orders.satisfied) + Number(orders.tolerating)).toBe(20);
	});

	it("reads one service's series, operations and dependencies", async () => {
		const series = await run(buildServiceSeriesQuery("otel_traces", day, 600, "orders"));
		expect(series.reduce((n, r) => n + Number(r.requests), 0)).toBe(20);
		const ops = await run(buildOperationsQuery("otel_traces", day, "orders"));
		expect(ops).toHaveLength(1);
		expect(ops[0].operation).toBe("GET /orders/{id}");
		const db = await run(buildDependenciesQuery("otel_traces", day, "orders", "database"));
		expect(db[0]).toMatchObject({ target: "postgresql", operation: "SELECT orders" });
		expect(Number(db[0].calls)).toBe(20);
		const ext = await run(buildDependenciesQuery("otel_traces", day, "orders", "external"));
		expect(ext[0]).toMatchObject({ target: "api.stripe.com" });
	});
});

// SHIELD: APM — errors, latency spread and deploys, on the exporter's own otel_traces (Events, StatusMessage).
(CLICKHOUSE ? describe : describe.skip)("APM service detail queries on ClickHouse", () => {
	const DB = "s360_apm_detail_test";
	const run = async (q: { sql: string; params: Record<string, unknown> }, db = DB) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		if (db) url.searchParams.set("database", db);
		for (const [k, v] of Object.entries(q.params)) url.searchParams.set(`param_${k}`, String(v));
		const res = await fetch(url, { method: "POST", body: q.sql });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? (JSON.parse(text).data as Record<string, unknown>[]) : [];
	};
	beforeAll(async () => {
		await run({ sql: `DROP DATABASE IF EXISTS ${DB}`, params: {} }, "");
		await run({ sql: `CREATE DATABASE ${DB}`, params: {} }, "");
		for (const ddl of otelTableQueries()) await run({ sql: ddl, params: {} });
		const rows: string[] = [];
		for (let i = 0; i < 10; i++) {
			const t = `2026-11-02 11:${String(10 + i).padStart(2, "0")}:00`;
			const version = i < 5 ? "1.0.0" : "1.1.0";
			const err = i % 3 === 0;
			const events = err ? `['exception'], [{'exception.type':'TimeoutError','exception.message':'upstream timed out'}]` : `[], []`;
			rows.push(
				`('${t}', 't${i}', 's${i}', '', 'GET /orders', 'Server', 'orders', {'service.version':'${version}','vcs.ref.head.revision':'abc${version}'}, ${(i + 1) * 10_000_000}, '${err ? "Error" : "Unset"}', '', [${err ? `'${t}'` : ""}], ${events})`
			);
		}
		await run({
			sql: `INSERT INTO otel_traces (Timestamp, TraceId, SpanId, ParentSpanId, SpanName, SpanKind, ServiceName, ResourceAttributes, Duration, StatusCode, StatusMessage, \`Events.Timestamp\`, \`Events.Name\`, \`Events.Attributes\`) VALUES ${rows.join(",")}`,
			params: {},
		});
	});
	afterAll(async () => {
		await run({ sql: `DROP DATABASE IF EXISTS ${DB}`, params: {} }, "");
	});

	it("groups errors by operation, exception type and message, with the latest trace", async () => {
		const rows = await run(buildErrorsQuery("otel_traces", day, "orders"));
		expect(rows).toEqual([expect.objectContaining({ operation: "GET /orders", type: "TimeoutError", message: "upstream timed out", count: "4", traceId: "t9", spanId: "s9" })]);
	});

	it("spreads requests over log-spaced latency buckets", async () => {
		const rows = await run(buildLatencyHistogramQuery("otel_traces", day, "orders"));
		expect(rows.reduce((n, r) => n + Number(r.requests), 0)).toBe(10);
		expect(Number(rows[0].bucket)).toBe(1);
		expect(rows.reduce((n, r) => n + Number(r.errors), 0)).toBe(4);
	});

	it("finds when each version was first seen", async () => {
		const rows = await run(buildDeploysQuery("otel_traces", day, "orders"));
		expect(rows.map((r) => [r.version, r.revision])).toEqual([["1.0.0", "abc1.0.0"], ["1.1.0", "abc1.1.0"]]);
		expect(Number(rows[1].firstSeen)).toBe(Date.parse("2026-11-02T11:15:00Z"));
	});
});
