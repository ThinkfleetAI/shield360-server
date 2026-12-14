// SHIELD: service map from the host — the controllers' connections, read from their own tables.
jest.mock("@/lib/apm/ebpf-store", () => ({ readEbpfMap: jest.fn(async () => ({ services: [], connections: [] })) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })),
	queryScopedTracesSql: jest.fn(),
}));

import { buildDependencyEdgesQuery, buildServiceEdgesQuery, MAP_MAX_WINDOW_MS } from "@/lib/apm/sql";
import { hostMatchesService, layoutMap, nodeId, type MapEdge, type MapNode } from "@/lib/apm/shared";
import { serviceMap } from "@/lib/apm/read";
import { readEbpfMap } from "@/lib/apm/ebpf-store";
import { queryScopedTracesSql } from "@/lib/platform/traces/clickhouse-read";

// SHIELD: APM — the service map's queries, layout and assembly.

const now = new Date("2026-11-02T12:30:00Z");
const day = { since: new Date(now.getTime() - 86_400_000), until: now };

const svc = (name: string): MapNode => ({ id: nodeId("service", name), kind: "service", label: name, perSecond: 1, errorRate: 0, p95: 10 });
const e = (a: string, b: string): MapEdge => ({ source: a, target: b, perSecond: 1, errorRate: 0, p95: 10 });

describe("service map", () => {
	it("bounds the join to six hours on both sides", () => {
		const q = buildServiceEdgesQuery("otel_traces", day);
		const times = Object.values(q.params).filter((v): v is number => typeof v === "number" && v > 1e12);
		expect(now.getTime() - Math.min(...times)).toBe(MAP_MAX_WINDOW_MS);
		expect(q.sql.match(/fromUnixTimestamp64Milli/g)?.length).toBe(4);
		expect(buildDependencyEdgesQuery("otel_traces", day).sql).toContain("'database'");
	});

	it("matches hosts to services", () => {
		const services = new Set(["orders", "checkout"]);
		expect(hostMatchesService("orders:8080", services)).toBe(true);
		expect(hostMatchesService("Orders.shop.svc.cluster.local", services)).toBe(true);
		expect(hostMatchesService("api.stripe.com", services)).toBe(false);
	});

	it("puts callers left of what they call, survives a cycle, and dependencies last", () => {
		const nodes = [svc("web"), svc("checkout"), svc("orders"), { ...svc("postgresql"), id: nodeId("database", "postgresql"), kind: "database" as const }];
		const edges = [e(nodes[0].id, nodes[1].id), e(nodes[1].id, nodes[2].id), e(nodes[0].id, nodes[2].id), e(nodes[2].id, nodes[1].id), e(nodes[2].id, nodes[3].id)];
		const at = Object.fromEntries(layoutMap(nodes, edges).map((p) => [p.id, p.layer]));
		expect(at[nodes[0].id]).toBe(0);
		expect(at[nodes[1].id]).toBeGreaterThan(0);
		expect(at[nodes[2].id]).toBeGreaterThan(0);
		expect(at[nodes[3].id]).toBeGreaterThan(Math.max(at[nodes[1].id], at[nodes[2].id]));
	});
});

const CLICKHOUSE = process.env.CLICKHOUSE_TEST_URL;
(CLICKHOUSE ? describe : describe.skip)("service map on ClickHouse", () => {
	const exec = async (sql: string, params: Record<string, unknown> = {}) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, String(v));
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
		for (let i = 0; i < 4; i++) {
			const t = `2026-11-02 12:1${i}:00`;
			rows.push(`('${t}', 't${i}', 'w${i}', '', 'GET /checkout', 'Server', 'web', {}, {}, 300000000, 'Unset')`);
			rows.push(`('${t}', 't${i}', 'wc${i}', 'w${i}', 'POST', 'Client', 'web', {}, {'server.address':'checkout:8080'}, 200000000, 'Unset')`);
			rows.push(`('${t}', 't${i}', 'c${i}', 'wc${i}', 'POST /orders', 'Server', 'checkout', {}, {}, 180000000, '${i === 0 ? "Error" : "Unset"}')`);
			rows.push(`('${t}', 't${i}', 'd${i}', 'c${i}', 'SELECT orders', 'Client', 'checkout', {}, {'db.system':'postgresql'}, 20000000, 'Unset')`);
			rows.push(`('${t}', 't${i}', 'x${i}', 'c${i}', 'POST', 'Client', 'checkout', {}, {'server.address':'api.stripe.com'}, 90000000, 'Unset')`);
		}
		await exec(`INSERT INTO otel_traces VALUES ${rows.join(",")}`);
		(queryScopedTracesSql as jest.Mock).mockImplementation(async (sql: string, _scope: unknown, _id: unknown, opts: { query_params?: Record<string, unknown> }) => ({
			err: null,
			data: await exec(sql, opts?.query_params),
		}));
	});

	it("draws web → checkout → postgresql and api.stripe.com, without checkout as an external host", async () => {
		const map = await serviceMap("t", "1h", now);
		const ids = map.nodes.map((n) => n.id).sort();
		expect(ids).toEqual(["database:postgresql", "external:api.stripe.com", "service:checkout", "service:web"]);
		const webToCheckout = map.edges.find((x) => x.source === "service:web" && x.target === "service:checkout")!;
		expect(webToCheckout.errorRate).toBeCloseTo(0.25);
		expect(webToCheckout.perSecond).toBeCloseTo(4 / 3600);
		expect(map.edges.some((x) => x.source === "service:checkout" && x.target === "database:postgresql")).toBe(true);
		expect(map.nodes.find((n) => n.id === "service:web")!.agentKey).toMatch(/^[0-9a-f]{16}$/);
	});
});

// SHIELD: service map from the host.
describe("host connections on the map", () => {
	it("merges the controllers' connections, and keeps the trace map when they cannot be read", async () => {
		(queryScopedTracesSql as jest.Mock).mockResolvedValue({ data: [], err: null });
		(readEbpfMap as jest.Mock).mockResolvedValueOnce({
			services: [],
			connections: [{ srcService: "api", dstService: "", dstWorkloadKey: "", dstIp: "10.0.0.9", dstPort: 6379, protocol: "redis", observations: 4, peak: 2, samples: 4 }],
		});
		const merged = await serviceMap("cfg_a", "1h");
		expect(merged.edges).toEqual([expect.objectContaining({ source: "service:api", target: "database:redis", sources: ["ebpf"], connections: 2 })]);
		expect((readEbpfMap as jest.Mock).mock.calls[0][0]).toBe("cfg_a");
		(readEbpfMap as jest.Mock).mockRejectedValueOnce(new Error("boom"));
		const traced = await serviceMap("cfg_a", "1h");
		expect(traced.edges).toEqual([]);
	});
});
