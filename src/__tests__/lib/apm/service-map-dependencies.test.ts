/** @jest-environment node */
// SHIELD: problems — the service map names AI providers and MCP servers, and
// sums a dependency's numbers from the calls it received.
jest.mock("@/lib/apm/ebpf-store", () => ({ readEbpfMap: jest.fn(async () => ({ services: [], connections: [] })) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })),
	queryScopedTracesSql: jest.fn(),
}));

import { buildDependencyEdgesQuery, MAP_MAX_WINDOW_MS } from "@/lib/apm/sql";
import { serviceMap, withDependencyTotals } from "@/lib/apm/read";
import { queryScopedTracesSql } from "@/lib/platform/traces/clickhouse-read";

const now = new Date("2026-11-09T12:00:00Z");

it("classifies database, MCP, AI provider and host calls in that order, within the map's bound", () => {
	const q = buildDependencyEdgesQuery("otel_traces", { since: new Date(now.getTime() - 86_400_000), until: now });
	expect(q.sql).toMatch(/multiIf\([\s\S]*'database'[\s\S]*'mcp'[\s\S]*'ai'[\s\S]*'external'\)/);
	expect(q.sql).toContain("gen_ai.provider.name");
	expect(q.sql).toContain("mcp.method.name");
	expect(q.sql).toMatch(/LIMIT \d+/);
	const times = Object.values(q.params).filter((v): v is number => typeof v === "number");
	expect(now.getTime() - Math.min(...times)).toBe(MAP_MAX_WINDOW_MS);
});

it("puts AI providers and MCP servers on the map with requests on edges and nodes", async () => {
	(queryScopedTracesSql as jest.Mock).mockImplementation(async (sql: string) => {
		if (sql.includes("quantilesTDigest")) return { err: null, data: [{ service: "agent", environment: "default", cluster: "default", requests: 900, errors: 9, latency: [1, 2, 3], satisfied: 900, tolerating: 0 }] };
		if (sql.includes("INNER JOIN")) return { err: null, data: [] };
		return {
			err: null,
			data: [
				{ source: "agent", target: "openai", kind: "ai", calls: 100, errors: 25, p95: 800 },
				{ source: "agent", target: "files", kind: "mcp", calls: 50, errors: 0, p95: 20 },
			],
		};
	});
	const map = await serviceMap("cfg", "15m", now);
	const ai = map.nodes.find((n) => n.id === "ai:openai")!;
	expect(ai).toMatchObject({ kind: "ai", requests: 100, errorRate: 0.25, p95: 800 });
	expect(map.nodes.find((n) => n.id === "mcp:files")).toMatchObject({ kind: "mcp", requests: 50 });
	expect(map.nodes.find((n) => n.id === "service:agent")).toMatchObject({ requests: 900 });
	expect(map.edges.find((e) => e.target === "ai:openai")).toMatchObject({ requests: 100, errorRate: 0.25 });
});

it("leaves services' own numbers alone when summing dependencies", () => {
	const nodes = withDependencyTotals(
		[
			{ id: "service:a", kind: "service", label: "a", perSecond: 1, errorRate: 0, p95: 1, requests: 10 },
			{ id: "database:pg", kind: "database", label: "pg", perSecond: null, errorRate: null, p95: null },
		],
		[
			{ source: "service:a", target: "database:pg", requests: 30, perSecond: 0, errorRate: 0.1, p95: 5 },
			{ source: "service:b", target: "database:pg", requests: 10, perSecond: 0, errorRate: 0.5, p95: 9 },
		],
		60
	);
	expect(nodes[0]).toMatchObject({ requests: 10, errorRate: 0 });
	expect(nodes[1].requests).toBe(40);
	expect(nodes[1].errorRate).toBeCloseTo(0.2);
	expect(nodes[1].p95).toBe(9);
});
