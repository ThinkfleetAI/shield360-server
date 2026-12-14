import {
	buildHostBreakdownQuery,
	buildHostEndpointsQuery,
	buildHostSamplesQuery,
	buildHostSeriesQuery,
	buildHostsQuery,
	MAX_WINDOW_MS,
} from "@/lib/external-apis/sql";
import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";

// SHIELD: external APIs — the queries' shape (bound values, a day at most,
// LIMITed, the project's own table), then the same queries on a real
// ClickHouse when CLICKHOUSE_TEST_URL is given (npx jest external-apis/sql
// with a server on it).

const now = new Date("2026-11-02T12:00:00Z");
const day = { since: new Date(now.getTime() - 86_400_000), until: now };
const exprs = {
	cost: "SpanAttributes['gen_ai.usage.cost']",
	provider: "if(notEmpty(SpanAttributes['gen_ai.provider.name']), SpanAttributes['gen_ai.provider.name'], SpanAttributes['gen_ai.system'])",
};
const sinceOf = (params: Record<string, unknown>) => Object.values(params).find((v) => typeof v === "number" && v > 1e12 && v < now.getTime()) as number;

describe("external API queries", () => {
	const all = (service?: string) => [
		buildHostsQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE, { service }),
		buildHostSeriesQuery("__TRACES__", day, 60, exprs, EXCLUDE_CODING_AGENT_WHERE, "api.stripe.com", { service }),
		buildHostEndpointsQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE, "api.stripe.com", { service }),
		buildHostBreakdownQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE, "api.stripe.com", { service }),
		buildHostSamplesQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE, "api.stripe.com", { service }),
	];

	it("reads only the project's own trace table, named by the reader", () => {
		for (const q of all()) {
			expect(q.sql).toContain("FROM __TRACES__");
			expect(q.sql).not.toMatch(/FROM\s+\w+\.\w+/);
		}
	});

	it("binds every value a person chose", () => {
		const evil = "x' OR 1=1 --";
		for (const q of [
			buildHostsQuery("t", day, exprs, EXCLUDE_CODING_AGENT_WHERE, { service: evil }),
			buildHostSamplesQuery("t", day, exprs, EXCLUDE_CODING_AGENT_WHERE, evil, { service: evil }),
		]) {
			expect(q.sql).not.toContain("1=1");
			expect(Object.values(q.params)).toContain(evil);
			expect(q.sql).toMatch(/ServiceName = \{p\d+:String\}/);
		}
	});

	it("reads a day at most, bounded on both sides, and LIMITs every read", () => {
		const month = { since: new Date(now.getTime() - 30 * 86_400_000), until: now };
		for (const q of [buildHostsQuery("t", month, exprs, EXCLUDE_CODING_AGENT_WHERE), buildHostSeriesQuery("t", month, 60, exprs, EXCLUDE_CODING_AGENT_WHERE, "h.example.com")]) {
			expect(now.getTime() - sinceOf(q.params)).toBe(MAX_WINDOW_MS);
			expect(q.sql).toMatch(/Timestamp >= fromUnixTimestamp64Milli\(\{p\d+:Int64\}\)/);
			expect(q.sql).toMatch(/Timestamp <= fromUnixTimestamp64Milli\(\{p\d+:Int64\}\)/);
		}
		for (const q of all("orders")) expect(q.sql).toMatch(/LIMIT \d+$/);
	});

	it("keeps client spans and model calls, never database calls or internal hosts", () => {
		const q = buildHostsQuery("t", day, exprs, EXCLUDE_CODING_AGENT_WHERE);
		expect(q.sql).toContain("SpanKind IN ('Client', 'SPAN_KIND_CLIENT')");
		expect(q.sql).toContain("db.system");
		expect(q.sql).toMatch(/NOT match\([\s\S]*\{p\d+:String\}\)$/m);
		// The host's attributes, in order.
		const at = (k: string) => q.sql.indexOf(`SpanAttributes['${k}'] != ''`);
		expect(at("server.address")).toBeLessThan(at("net.peer.name"));
		expect(at("net.peer.name")).toBeLessThan(at("url.full"));
		expect(at("url.full")).toBeLessThan(at("http.url"));
	});

	it("sums app cost's per-call figure, coding agents left out", () => {
		const q = buildHostsQuery("t", day, exprs, EXCLUDE_CODING_AGENT_WHERE);
		expect(q.sql).toContain(`sumIf(if(isFinite(toFloat64OrZero(${exprs.cost}))`);
		expect(q.sql).toContain(EXCLUDE_CODING_AGENT_WHERE);
	});

	it("reads without a service filter when none is chosen", () => {
		expect(buildHostsQuery("t", day, exprs, EXCLUDE_CODING_AGENT_WHERE).sql).not.toContain("ServiceName =");
	});
});

const CLICKHOUSE = process.env.CLICKHOUSE_TEST_URL;
(CLICKHOUSE ? describe : describe.skip)("external API queries on ClickHouse", () => {
	const run = async (q: { sql: string; params: Record<string, unknown> }) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		for (const [k, v] of Object.entries(q.params)) url.searchParams.set(`param_${k}`, String(v));
		const res = await fetch(url, { method: "POST", body: q.sql.replaceAll("__TRACES__", "ext_otel_traces") });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? (JSON.parse(text).data as Record<string, unknown>[]) : [];
	};
	const exec = (sql: string) => run({ sql, params: {} });
	const go = (q: { sql: string; params: Record<string, unknown> }) => run(q);

	beforeAll(async () => {
		await exec("DROP TABLE IF EXISTS ext_otel_traces");
		await exec(`CREATE TABLE ext_otel_traces (
			Timestamp DateTime64(9), TraceId String, SpanId String, ParentSpanId String, SpanName LowCardinality(String),
			SpanKind LowCardinality(String), ServiceName LowCardinality(String), ResourceAttributes Map(LowCardinality(String), String),
			SpanAttributes Map(LowCardinality(String), String), Duration UInt64, StatusCode LowCardinality(String)
		) ENGINE = MergeTree ORDER BY (ServiceName, SpanName, Timestamp)`);
		const rows: string[] = [];
		const row = (t: string, id: string, name: string, kind: string, service: string, attrs: string, ms: number, status = "Unset") =>
			rows.push(`('2026-11-02 11:${t}:00', 'trace-${id}', 'span-${id}', 'root', '${name}', '${kind}', '${service}', {}, ${attrs}, ${ms * 1_000_000}, '${status}')`);
		for (let i = 0; i < 10; i++) {
			const t = String(10 + i).padStart(2, "0");
			// Stripe over HTTP: one in five fails with a 402.
			row(t, `s${i}`, "POST", "Client", i % 2 ? "checkout" : "billing", `{'server.address':'API.Stripe.com','http.request.method':'POST','url.full':'https://api.stripe.com/v1/customers/${4000 + i}/charges/ch_3MmlLrLkdIwHu7ix0snN0B${10 + i}','http.response.status_code':'${i % 5 ? 200 : 402}'}`, 100 + i * 10, i % 5 ? "Unset" : "Error");
			// OpenAI: the model call, and the HTTP span under it.
			row(t, `o${i}`, "chat gpt-4o", "Client", "checkout", `{'server.address':'api.openai.com','gen_ai.provider.name':'openai','gen_ai.usage.cost':'0.01'}`, 900);
			row(t, `h${i}`, "POST", "Client", "checkout", `{'url.full':'https://api.openai.com:443/v1/chat/completions','http.response.status_code':'200'}`, 880);
		}
		// Not external: a database, another service, a private address, a server span, a coding agent's priced call.
		row("30", "db", "SELECT", "Client", "checkout", `{'db.system':'postgresql','server.address':'db.example.com'}`, 5);
		row("30", "svc", "GET", "Client", "checkout", `{'server.address':'orders:8080'}`, 5);
		row("30", "ip", "GET", "Client", "checkout", `{'server.address':'10.0.3.4'}`, 5);
		row("30", "k8s", "GET", "Client", "checkout", `{'server.address':'orders.shop.svc.cluster.local'}`, 5);
		row("30", "srv", "GET /x", "Server", "checkout", `{'server.address':'shop.example.com'}`, 5);
		rows.push(`('2026-11-02 11:31:00', 'ca', 'ca', '', 'chat', 'Client', 'claude-code', {'coding_agent.client':'claude-code'}, {'server.address':'api.anthropic.com','gen_ai.provider.name':'anthropic','gen_ai.usage.cost':'5'}, 1000000, 'Unset')`);
		// Outside the window.
		rows.push(`('2026-10-01 11:00:00', 'old', 'old', '', 'POST', 'Client', 'checkout', {}, {'server.address':'api.stripe.com'}, 1000000, 'Unset')`);
		await exec(`INSERT INTO ext_otel_traces VALUES ${rows.join(",")}`);
	});

	it("lists external hosts only, lowercased and without a port, split by model calls", async () => {
		const rows = await go(buildHostsQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE));
		const hosts = new Set(rows.map((r) => r.host));
		expect([...hosts].sort()).toEqual(["api.anthropic.com", "api.openai.com", "api.stripe.com"]);
		const stripe = rows.find((r) => r.host === "api.stripe.com")!;
		expect(Number(stripe.calls)).toBe(10);
		expect(Number(stripe.errors)).toBe(2);
		expect(Number(stripe.serviceCount)).toBe(2);
		expect(stripe.statuses).toEqual([
			["200", "402"],
			["8", "2"],
		]);
		const openai = rows.filter((r) => r.host === "api.openai.com");
		const model = openai.find((r) => Number(r.ai) === 1)!;
		expect(Number(model.calls)).toBe(10);
		expect(model.provider).toBe("openai");
		expect(Number(model.usage)).toBeCloseTo(0.1);
		expect(Number(openai.find((r) => Number(r.ai) === 0)!.calls)).toBe(10);
		// The coding agent's call is a host, but its cost is not usage.
		expect(Number(rows.find((r) => r.host === "api.anthropic.com")!.usage)).toBe(0);
	});

	it("narrows to one service", async () => {
		const rows = await go(buildHostsQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE, { service: "billing" }));
		expect(rows.map((r) => [r.host, Number(r.calls)])).toEqual([["api.stripe.com", 5]]);
	});

	it("reads one host's series, endpoints, breakdown and samples", async () => {
		const series = await go(buildHostSeriesQuery("__TRACES__", day, 600, exprs, EXCLUDE_CODING_AGENT_WHERE, "api.stripe.com"));
		expect(series.reduce((n, r) => n + Number(r.calls), 0)).toBe(10);
		const endpoints = await go(buildHostEndpointsQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE, "api.stripe.com"));
		expect(endpoints.map((r) => r.endpoint)).toEqual(["POST /v1/customers/{id}/charges/{id}"]);
		const model = await go(buildHostEndpointsQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE, "api.openai.com"));
		expect(model.map((r) => r.endpoint).sort()).toEqual(["/v1/chat/completions", "chat gpt-4o"]);
		const breakdown = await go(buildHostBreakdownQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE, "api.stripe.com"));
		expect(breakdown.reduce((n, r) => n + Number(r.calls), 0)).toBe(10);
		expect(new Set(breakdown.map((r) => r.service))).toEqual(new Set(["billing", "checkout"]));
		const samples = await go(buildHostSamplesQuery("__TRACES__", day, exprs, EXCLUDE_CODING_AGENT_WHERE, "api.stripe.com"));
		expect(samples.filter((s) => Number(s.error) === 1)).toHaveLength(2);
		expect(samples[0]).toMatchObject({ traceId: expect.stringMatching(/^trace-s/), spanId: expect.stringMatching(/^span-s/) });
	});
});
