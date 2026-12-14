/**
 * @jest-environment node
 *
 * SHIELD: cost behind everything — the entity cost read. One read per list
 * (one model usage read, one compute report shared and kept, one trace query
 * for a page of traces), each figure the sum of its parts and labelled,
 * agreeing with the reads Finance and Costs show (Costs → Apps' split by app,
 * Costs → Compute's app, route, host and workload charges).
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/platform/llm/cost", () => ({ getProviderKeyPath: () => ({ paths: [], keyPath: "p" }) }));
jest.mock("@/helpers/server/trace", () => ({ getTraceMappingKeyFullPath: (key: string) => (key === "cost" ? "gen_ai.usage.cost" : key) }));

import { buildTraceCostQuery, computePerRequest, readAiAssetCosts, readEngineeringCosts, type EntityCostDeps } from "@/lib/platform/cost/entity-cost";
import { composeAppCosts, type AppUsageRow } from "@/lib/platform/spend/app-cost";
import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";
import type { ComputeCostReport } from "@/lib/platform/compute-cost/shared";

const NOW = new Date("2026-11-17T12:00:00Z");
const WINDOW = { start: new Date("2026-11-17T11:00:00Z"), end: NOW };

const usage: AppUsageRow[] = [
	{ app: "checkout", provider: "openai", model: "gpt-4o", vendor: "openai", amount: 1.25, calls: 100, tokens: 1000 },
	{ app: "checkout", provider: "anthropic", model: "claude-sonnet", vendor: "anthropic", amount: 0.75, calls: 50, tokens: 500 },
	{ app: "search", provider: "openai", model: "GPT-4o", vendor: "openai", amount: 0.5, calls: 25, tokens: 100 },
];

const report = {
	window: { start: WINDOW.start.toISOString(), end: NOW.toISOString() },
	hours: 1,
	currency: "USD",
	clusters: [
		{ cluster: "prod", basis: "billed", rates: { cpuCoreHour: 0.03, memGiBHour: 0.004 }, billProject: "p", capacityKnown: true, requestsKnown: true, capacity: 10, allocated: 5, idle: 5, overhead: 0, nodes: 2, pods: 4 },
		{ cluster: "edge", basis: "list", rates: { cpuCoreHour: 0.03, memGiBHour: 0.004 }, billProject: null, capacityKnown: false, requestsKnown: false, capacity: null, allocated: 1, idle: null, overhead: 0, nodes: 1, pods: 1 },
	],
	apps: [
		{ app: "checkout", source: "traces", clusters: ["prod"], namespaces: ["shop"], pods: 3, cost: 4, cpuCost: 3, memoryCost: 1, servicesCost: 0, serversCost: 0, monthly: 2920, efficiency: 0.5, services: [] },
		{ app: "billing", source: "traces", clusters: ["prod"], namespaces: ["shop"], pods: 1, cost: 1, cpuCost: 1, memoryCost: 0, servicesCost: 0, serversCost: 0, monthly: 730, efficiency: 0.5, services: [] },
	],
	sizing: [],
	workloads: [
		{ key: "prod/shop/checkout", cluster: "prod", namespace: "shop", workload: "checkout", app: "checkout", pods: 2, cost: 3, basis: "billed" },
		{ key: "edge/shop/checkout", cluster: "edge", namespace: "shop", workload: "checkout", app: "checkout", pods: 1, cost: 1, basis: "list" },
		{ key: "prod/shop/billing", cluster: "prod", namespace: "shop", workload: "billing", app: "billing", pods: 1, cost: 1, basis: "billed" },
	],
	servers: [
		{ name: "vm-1", kind: "host", basis: "list", apps: ["search"], cost: 2.5, cores: 4, memoryBytes: 8e9, inBill: false },
		{ name: "proj-x", kind: "bill", basis: "billed", apps: ["x"], cost: 9, cores: null, memoryBytes: null, inBill: false },
	],
	unassigned: [],
	totals: { cost: 5, idle: 5, overhead: 0, unassigned: 0, monthly: 0, monthlySaving: 0 },
	requests: {
		routes: [
			{ app: "checkout", route: "GET /cart", requests: 1000, share: 0.75, cost: 3, monthly: 0, perThousand: 3 },
			{ app: "checkout", route: "POST /pay", requests: 1000, share: 0.25, cost: 1, monthly: 0, perThousand: 1 },
			{ app: "billing", route: "GET /cart", requests: 10, share: 1, cost: 1, monthly: 0, perThousand: 100 },
		],
		customers: [],
		untagged: null,
		unsplitApps: [],
	},
	empty: false,
	truncated: false,
} as unknown as ComputeCostReport;

function deps(overrides: Partial<EntityCostDeps> = {}) {
	return {
		appUsage: jest.fn(async () => usage),
		compute: jest.fn(async () => report),
		traces: jest.fn(async () => [] as Record<string, unknown>[]),
		...overrides,
	};
}

beforeEach(() => clearCommandCenterCache());

describe("services", () => {
	it("prices a page of services in one model usage read and one compute report", async () => {
		const d = deps();
		const out = await readEngineeringCosts("cfg_a", { kind: "service", ids: ["checkout", "search", "billing", "idle"], window: WINDOW }, d, NOW);
		expect(d.appUsage).toHaveBeenCalledTimes(1);
		expect(d.appUsage).toHaveBeenCalledWith("cfg_a", WINDOW);
		expect(d.compute).toHaveBeenCalledTimes(1);
		expect(d.traces).not.toHaveBeenCalled();
		expect(out.costs.checkout).toEqual({
			amount: 6,
			label: "estimated",
			parts: [
				{ source: "ai_usage", amount: 2 },
				{ source: "compute", amount: 4, basis: "billed" },
			],
		});
		expect(out.costs.search).toEqual({ amount: 0.5, label: "estimated", parts: [{ source: "ai_usage", amount: 0.5 }] });
		expect(out.costs.billing.parts).toEqual([{ source: "compute", amount: 1, basis: "billed" }]);
		// Nothing priced: no figure, not a zero.
		expect(out.costs.idle).toBeUndefined();
		expect(out).toMatchObject({ kind: "service", scope: "project", currency: "USD", partial: [], window: { start: WINDOW.start.toISOString(), end: NOW.toISOString() } });
	});

	it("agrees with Costs → Apps and Costs → Compute: the same rows, the same app figures", async () => {
		const out = await readEngineeringCosts("cfg_a", { kind: "service", ids: ["checkout", "search"], window: WINDOW }, deps(), NOW);
		const apps = composeAppCosts({ window: WINDOW, current: usage, previous: [], daily: [], billedVendors: new Set(["openai"]) }).apps;
		for (const row of apps) {
			const ai = out.costs[row.app].parts.find((p) => p.source === "ai_usage")?.amount;
			expect(ai).toBe(row.amount);
		}
		const compute = out.costs.checkout.parts.find((p) => p.source === "compute")?.amount;
		expect(compute).toBe(report.apps.find((a) => a.app === "checkout")?.cost);
	});

	it("shares one compute report across lists of the same range and keeps it", async () => {
		const d = deps();
		await readEngineeringCosts("cfg_a", { kind: "service", ids: ["checkout"], window: WINDOW }, d, NOW);
		await readEngineeringCosts("cfg_a", { kind: "host", ids: ["vm-1"], window: WINDOW }, d, NOW);
		await readEngineeringCosts("cfg_a", { kind: "endpoint", ids: ["GET /cart"], window: WINDOW, service: "checkout" }, d, NOW);
		expect(d.compute).toHaveBeenCalledTimes(1);
		// Another environment is its own report.
		await readEngineeringCosts("cfg_b", { kind: "host", ids: ["vm-1"], window: WINDOW }, d, NOW);
		expect(d.compute).toHaveBeenCalledTimes(2);
	});

	it("still shows compute when model usage cannot be read, and says which part is missing", async () => {
		const d = deps({ appUsage: jest.fn(async () => Promise.reject(new Error("timeout"))) });
		const out = await readEngineeringCosts("cfg_a", { kind: "service", ids: ["checkout"], window: WINDOW }, d, NOW);
		expect(out.partial).toEqual(["ai_usage"]);
		expect(out.costs.checkout.parts).toEqual([{ source: "compute", amount: 4, basis: "billed" }]);
	});
});

describe("endpoints, hosts, workloads and models", () => {
	it("an endpoint is its route's share of its own service's compute", async () => {
		const out = await readEngineeringCosts("cfg_a", { kind: "endpoint", ids: ["GET /cart", "POST /pay", "GET /none"], window: WINDOW, service: "checkout" }, deps(), NOW);
		expect(out.costs["GET /cart"]).toEqual({ amount: 3, label: "estimated", parts: [{ source: "compute_share", amount: 3, basis: "billed" }], perThousand: 3 });
		expect(out.costs["POST /pay"].amount).toBe(1);
		expect(out.costs["GET /none"]).toBeUndefined();
	});

	it("a host is its server charge; a bill project is not a host", async () => {
		const out = await readEngineeringCosts("cfg_a", { kind: "host", ids: ["vm-1", "proj-x"], window: WINDOW }, deps(), NOW);
		expect(out.costs["vm-1"]).toEqual({ amount: 2.5, label: "estimated", parts: [{ source: "compute", amount: 2.5, basis: "list" }] });
		expect(out.costs["proj-x"]).toBeUndefined();
	});

	it("a workload adds up its pods over every cluster it runs in", async () => {
		const out = await readEngineeringCosts("cfg_a", { kind: "workload", ids: ["shop/checkout", "shop/billing"], window: WINDOW }, deps(), NOW);
		expect(out.costs["shop/checkout"]).toEqual({ amount: 4, label: "estimated", parts: [{ source: "compute", amount: 4, basis: "list" }] });
		expect(out.costs["shop/billing"].parts[0]).toEqual({ source: "compute", amount: 1, basis: "billed" });
	});

	it("a model is its model usage, whatever the case of its name", async () => {
		const d = deps();
		const out = await readEngineeringCosts("cfg_a", { kind: "model", ids: ["gpt-4o"], window: WINDOW }, d, NOW);
		expect(out.costs["gpt-4o"].amount).toBe(1.75);
		expect(out.costs["gpt-4o"].perThousand).toBeCloseTo(14);
		expect(d.compute).not.toHaveBeenCalled();
	});
});

describe("traces", () => {
	it("prices a page of traces in one bounded query: model usage plus the root app's compute per request", async () => {
		const d = deps({
			traces: jest.fn(async () => [
				{ id: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ai: 0.02, root: "checkout", server: "checkout" },
				{ id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", ai: 0, root: "", server: "billing" },
			]),
		});
		const ids = ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "cccccccccccccccccccccccccccccccc"];
		const out = await readEngineeringCosts("cfg_a", { kind: "trace", ids, window: WINDOW }, d, NOW);
		expect(d.traces).toHaveBeenCalledTimes(1);
		const [, q] = (d.traces as jest.Mock).mock.calls[0];
		expect(q.params.ids).toEqual(ids);
		expect(q.sql).toContain("LIMIT 3");
		// checkout: 4 over 2,000 requests; billing: 1 over 10.
		expect(out.costs[ids[0]]).toEqual({ amount: 0.022, label: "estimated", parts: [{ source: "ai_usage", amount: 0.02 }, { source: "compute_share", amount: 0.002 }] });
		expect(out.costs[ids[1]].parts).toEqual([{ source: "compute_share", amount: 0.1 }]);
		expect(out.costs[ids[2]]).toBeUndefined();
	});

	it("binds every value and keeps coding agents out, as the ledger does", () => {
		const q = buildTraceCostQuery(["abcdabcdabcdabcd"], WINDOW);
		expect(q.sql).toContain("TraceId IN {ids:Array(String)}");
		expect(q.sql).toContain("coding_agent.client");
		expect(q.sql).not.toContain("abcdabcdabcdabcd");
		expect(q.params).toEqual({ ids: ["abcdabcdabcdabcd"], start: WINDOW.start.getTime(), end: NOW.getTime() });
	});

	it("an app with no requests has no compute per request", () => {
		expect(computePerRequest(null).size).toBe(0);
		expect(computePerRequest(report).get("checkout")).toBeCloseTo(0.002);
	});
});

describe("Compliance's AI assets", () => {
	it("applications, agents and models from one model usage read", async () => {
		const appUsage = jest.fn(async () => usage);
		const out = await readAiAssetCosts("cfg_a", ["app:checkout", "model:gpt-4o", "app:nothing"], WINDOW, { appUsage }, NOW);
		expect(appUsage).toHaveBeenCalledTimes(1);
		expect(out.kind).toBe("ai_asset");
		expect(out.costs["app:checkout"].amount).toBe(2);
		expect(out.costs["model:gpt-4o"].amount).toBe(1.75);
		expect(out.costs["app:nothing"]).toBeUndefined();
	});
});
