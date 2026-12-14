/**
 * @jest-environment node
 *
 * SHIELD: network flows — an Edge instance's sampled IDS (ids.flow) and DNS
 * (dns.query) records merged into who talked to whom: the read (bounded,
 * bound, one instance), the merge (by inside address, outside name or
 * address, and protocol, with counts), masking, and the drill to the events.
 * All data is mocked: no ClickHouse, no database.
 */

const mockPrisma = {
	gatewayAction: { findMany: jest.fn(async () => []) },
	raspSetting: { findFirst: jest.fn(async () => null) },
	securityRuleSetVersion: { findFirst: jest.fn(async () => null) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));

import { composeDetail } from "@/lib/security/live/detail";
import { composeFlows } from "@/lib/security/live/flows";
import { edgeFlowsDetailQuery, readDetail, type LiveReader } from "@/lib/security/live/read";
import { NO_LIVE_ACCESS, SLV_STORY_WINDOW_MS, type LiveAccess } from "@/lib/security/live/shared";
import { flowEventsHref } from "@/components/(playground)/security/live/live-flows";

const END = new Date("2026-11-25T12:00:00.000Z");
const ALL: LiveAccess = { agents: true, contain: true, act: true, cases: true, clientIps: true };

const rows = [
	// The DNS filter: 10.0.0.12 looked up evil.example.
	{ rule: "dns.query", inside: "10.0.0.12", name: "evil.example", network: "", ip: "", protocol: "dns", flows: 30 },
	// Suricata saw the same lookup on the wire: merged with the DNS filter's.
	{ rule: "ids.flow", inside: "10.0.0.12", name: "evil.example", network: "203.0.113.0/24", ip: "", protocol: "dns", flows: 5 },
	// Then a TLS connection to it.
	{ rule: "ids.flow", inside: "10.0.0.12", name: "EVIL.example", network: "203.0.113.0/24", ip: "203.0.113.9", protocol: "tls", flows: 12 },
	// A flow with no name: the outside address.
	{ rule: "ids.flow", inside: "10.0.0.40", name: "", network: "198.51.100.0/24", ip: "198.51.100.7", protocol: "tcp", flows: 3 },
	// Not a flow record: ignored.
	{ rule: "netfw.flow", inside: "", name: "", network: "192.0.2.0/24", ip: "", protocol: "tcp", flows: 99 },
];

describe("edgeFlowsDetailQuery", () => {
	it("reads one instance's sampled IDS and DNS records over the window, grouped and LIMITed, every value bound", () => {
		const { sql, params } = edgeFlowsDetailQuery("otel_traces", END, "edge-'prod", "203.0.113.0/24");
		expect(sql).toContain("Timestamp >= toDateTime64({start:UInt64}, 9)");
		expect(params.end).toBe(Math.ceil(END.getTime() / 1000));
		expect(Number(params.end) - Number(params.start)).toBe(SLV_STORY_WINDOW_MS / 1000);
		expect(sql).toContain("a['shield360.edge.rule'] IN ('ids.flow', 'dns.query')");
		expect(sql).toContain("{f_instance:String}");
		expect(sql).toContain("a['shield360.edge.client.network'] = {f_network:String}");
		expect(params).toMatchObject({ f_instance: "edge-'prod", f_network: "203.0.113.0/24" });
		expect(sql).not.toContain("edge-'prod");
		expect(sql).toMatch(/GROUP BY rule, inside, name, network, ip, protocol ORDER BY flows DESC LIMIT 100$/);
		expect(sql).not.toContain("http.path");
	});

	it("is read for an Edge instance only, beside its firewall flows", async () => {
		const seen: string[] = [];
		const reader: LiveReader = {
			traces: async (_db, build) => {
				const { sql } = build("otel_traces");
				seen.push(sql);
				return sql.includes("'ids.flow', 'dns.query'") ? rows : [];
			},
			collector: async () => [],
		};
		const raw = await readDetail("db_a", { edge: { instance: "edge-prod" }, rasp: null, agents: null }, END, false, reader);
		expect(raw.flows).toEqual(rows);
		expect(seen.filter((s) => s.includes("'ids.flow', 'dns.query'"))).toHaveLength(1);
		seen.length = 0;
		const client = await readDetail("db_a", { edge: { network: "203.0.113.0/24" }, rasp: null, agents: null }, END, false, reader);
		expect(client.flows).toBeUndefined();
		expect(seen.some((s) => s.includes("'ids.flow', 'dns.query'"))).toBe(false);
	});

	it("a failed read is the part's error state, not the panel's", async () => {
		const reader: LiveReader = {
			traces: async (_db, build) => {
				const { sql } = build("otel_traces");
				if (sql.includes("'ids.flow', 'dns.query'")) throw new Error("boom");
				return [];
			},
			collector: async () => [],
		};
		const raw = await readDetail("db_a", { edge: { instance: "edge-prod" }, rasp: null, agents: null }, END, false, reader);
		expect(raw.flows).toBeNull();
		const d = composeDetail(raw, ALL, 15);
		expect(d.flows).toEqual({ state: "failed", records: 0, rows: [] });
		expect(d.edge?.state).toBe("ok");
	});
});

describe("composeFlows", () => {
	it("merges IDS and DNS records by inside address, outside name and protocol, with counts", () => {
		const f = composeFlows(rows, ALL);
		expect(f.state).toBe("ok");
		expect(f.records).toBe(50);
		expect(f.rows).toEqual([
			{ inside: "10.0.0.12", outside: "evil.example", protocol: "dns", flows: 35, sources: ["dns", "ids"], drill: { name: "evil.example", inside: "10.0.0.12" } },
			{ inside: "10.0.0.12", outside: "evil.example", protocol: "tls", flows: 12, sources: ["ids"], drill: { name: "evil.example", inside: "10.0.0.12" } },
			{ inside: "10.0.0.40", outside: "198.51.100.7", protocol: "tcp", flows: 3, sources: ["ids"], drill: { client: "198.51.100.7", inside: "10.0.0.40" } },
		]);
	});

	it("masks inside and outside addresses for viewers who may not see them, and never drills by one", () => {
		const f = composeFlows(rows, NO_LIVE_ACCESS);
		expect(f.rows.map((r) => [r.inside, r.outside])).toEqual([
			["10.0.0.0/24", "evil.example"],
			["10.0.0.0/24", "evil.example"],
			["10.0.0.0/24", "198.51.100.0/24"],
		]);
		expect(f.rows[2].drill).toEqual({ client: "198.51.100.0/24" });
		expect(JSON.stringify(f)).not.toMatch(/10\.0\.0\.12|10\.0\.0\.40|198\.51\.100\.7|203\.0\.113\.9/);
	});

	it("empty and missing reads", () => {
		expect(composeFlows([], ALL)).toEqual({ state: "ok", records: 0, rows: [] });
		expect(composeFlows(null, ALL)).toEqual({ state: "failed", records: 0, rows: [] });
		expect(composeDetail({ at: END.toISOString(), edgeFacets: [], edgeRecent: [] }, ALL, 15).flows).toBeNull();
	});
});

describe("flowEventsHref", () => {
	it("opens the row's events: the family, the instance, the name and the inside address, over the window", () => {
		const [row] = composeFlows(rows, ALL).rows;
		const span = { from: END.getTime() - SLV_STORY_WINDOW_MS, to: END.getTime() };
		const href = new URL(flowEventsHref(row, "dns", "edge-prod", span), "https://x.test");
		expect(href.pathname).toBe("/security/waf");
		expect(Object.fromEntries(href.searchParams)).toEqual({
			source: "waf",
			category: "dns",
			instance: "edge-prod",
			name: "evil.example",
			inside: "10.0.0.12",
			from: new Date(span.from).toISOString(),
			to: END.toISOString(),
		});
		expect(new URL(flowEventsHref(row, "ids", undefined, span), "https://x.test").searchParams.get("category")).toBe("ids");
	});
});
