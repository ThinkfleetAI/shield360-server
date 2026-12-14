/**
 * @jest-environment node
 */
// The reads behind the AI inventory: every one scoped to the caller's tenant,
// shadow AI's evidence rules applied, and a source that fails named rather
// than taking the register down with it.
const mockPrisma = {
	agentIdentity: { findMany: jest.fn() },
	toolResource: { findMany: jest.fn() },
	subscription: { findMany: jest.fn() },
};
// SHIELD: code security — scans are read by lib/security/code/governance.ts, tested on its own.
jest.mock("@/lib/security/code/governance", () => ({
	readCodeAiComponents: jest.fn(async () => []),
	readCodeScanEvidence: jest.fn(async () => ({ targets: 0, current: 0, stale: [], aiComponents: 0, openSevere: 0, overdue: 0, triageDays: 30, maxAgeDays: 30 })),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/platform/spend/key-hygiene", () => ({
	...jest.requireActual("@/lib/platform/spend/key-hygiene"),
	keyHygiene: jest.fn(),
}));
jest.mock("@/lib/platform/agent-gateway/least-privilege", () => ({ leastPrivilege: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { dataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { keyHygiene } from "@/lib/platform/spend/key-hygiene";
import { leastPrivilege } from "@/lib/platform/agent-gateway/least-privilege";
import { concurrencyLimit, INVENTORY_READ_CONCURRENCY, readInventorySources } from "@/lib/platform/governance/inventory/sources";

const direct = intelligenceDataCollector as jest.Mock;
const openplait = dataCollector as jest.Mock;
const TENANT = "cfg_a";
const NOW = new Date("2026-09-28T12:00:00Z");

/** Answers each query by the table it reads. */
function answer(tables: Record<string, unknown[] | string>) {
	return async ({ query }: { query: string }) => {
		for (const [table, rows] of Object.entries(tables)) {
			// ClickHouse errors arrive as the server's message.
			if (query.includes(`FROM ${table}`)) return typeof rows === "string" ? { err: rows } : { data: rows };
		}
		return { data: [] };
	};
}

beforeEach(() => {
	jest.clearAllMocks();
	mockPrisma.agentIdentity.findMany.mockResolvedValue([]);
	mockPrisma.toolResource.findMany.mockResolvedValue([]);
	mockPrisma.subscription.findMany.mockResolvedValue([]);
	direct.mockImplementation(answer({}));
	openplait.mockImplementation(answer({}));
	(keyHygiene as jest.Mock).mockResolvedValue({ items: [] });
	(leastPrivilege as jest.Mock).mockResolvedValue({ findings: [] });
});

describe("readInventorySources", () => {
	it("scopes every collector, spend and gateway-call query to the tenant, and reads traces from the tenant's own database", async () => {
		await readInventorySources(TENANT, NOW);
		const queries = direct.mock.calls.map(([params, , tenant]) => ({ query: params.query as string, tenant }));
		expect(queries.length).toBeGreaterThanOrEqual(8);
		for (const { query, tenant } of queries) {
			expect(tenant).toBe(TENANT);
			if (query.includes("shield360_agents_summary")) continue;
			expect(query).toContain(`database_config_id = '${TENANT}'`);
		}
		const calls = openplait.mock.calls.map(([params, , tenant]) => ({ query: params.query as string, tenant }));
		expect(calls).toEqual([{ query: expect.stringContaining(`database_config_id = '${TENANT}'`), tenant: TENANT }]);
		expect(calls[0].query).toContain("shield360_agent_tool_calls");
	});

	it("reads only the tenant's gateway agents, resources and subscriptions, and only live agents and grants", async () => {
		await readInventorySources(TENANT, NOW);
		const agentsWhere = mockPrisma.agentIdentity.findMany.mock.calls[0][0];
		expect(agentsWhere.where).toEqual({ databaseConfigId: TENANT, revokedAt: null });
		expect(agentsWhere.select.grants.where).toEqual({ databaseConfigId: TENANT, OR: [{ expiresAt: null }, { expiresAt: { gt: NOW } }] });
		expect(mockPrisma.toolResource.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: TENANT });
		expect(mockPrisma.subscription.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: TENANT });
		expect(keyHygiene).toHaveBeenCalledWith(TENANT, NOW);
		expect(leastPrivilege).toHaveBeenCalledWith(TENANT, NOW);
	});

	it("refuses a malformed tenant before any query is built", async () => {
		await expect(readInventorySources("x' OR 1=1 --", NOW)).rejects.toThrow(/valid tenant/);
		expect(direct).not.toHaveBeenCalled();
	});

	it("leaves browsers and address-only Google traffic to the websites list, as shadow AI does", async () => {
		direct.mockImplementation(
			answer({
				shield360_collector_network_observations: [
					{ provider: "openai", process: "python3", user_name: "ana", host_name: "m1", has_key: 1, samples: 4 },
					{ provider: "openai", process: "Google Chrome", user_name: "ana", host_name: "m1", has_key: 0, samples: 9 },
					{ provider: "google", process: "Slack Helper", user_name: "ana", host_name: "m1", has_key: 0, samples: 3 },
					{ provider: "google", process: "node", user_name: "ben", host_name: "m2", has_key: 1, samples: 2 },
				],
			})
		);
		const { input } = await readInventorySources(TENANT, NOW);
		expect(input.network.map((n) => `${n.process}:${n.provider}`)).toEqual(["python3:openai", "node:google"]);
	});

	it("keeps only live keys, dated by the later of last use and last bill, with #220's issues and #224's findings", async () => {
		direct.mockImplementation(
			answer({
				shield360_vendor_keys: [
					{ source: "openai_costs", key_id: "k1", name: "backend", hint_hash: "0123456789abcdef", status: "active", created_at: "2026-01-01 00:00:00", last_used_at: "2026-08-01 00:00:00" },
					{ source: "openai_costs", key_id: "k2", name: "old", hint_hash: "", status: "revoked", created_at: "2026-01-01 00:00:00", last_used_at: "\\N" },
				],
				"shield360_vendor_costs_v2 FINAL\n\t\t\t\t\tWHERE": [{ key_id: "k1", day: "2026-09-10" }],
			})
		);
		(keyHygiene as jest.Mock).mockResolvedValue({ items: [{ keyId: "k1", issues: ["unowned"] }] });
		(leastPrivilege as jest.Mock).mockResolvedValue({ findings: [{ agentId: "ag1" }, { agentId: "ag1" }, { agentId: "ag2" }] });
		const { input } = await readInventorySources(TENANT, NOW);
		expect(input.keys).toEqual([expect.objectContaining({ keyId: "k1", lastActivity: "2026-09-10T00:00:00.000Z" })]);
		expect(input.keyIssues.get("k1")).toEqual(["unowned"]);
		expect(Object.fromEntries(input.accessFindings)).toEqual({ ag1: 2, ag2: 1 });
	});

	it("reads a table not created yet as empty, and names a source that failed while still reading the rest", async () => {
		direct.mockImplementation(
			answer({
				shield360_collector_usage: "Code: 60. DB::Exception: Table shield360.shield360_collector_usage doesn't exist (UNKNOWN_TABLE)",
				shield360_collector_site_activity: "Code: 159. Timeout exceeded",
				shield360_collector_app_activity: [{ name: "ChatGPT", user_name: "ana", host_name: "m1", seconds: 60 }],
			})
		);
		mockPrisma.subscription.findMany.mockRejectedValue(new Error("connection reset"));
		const { input, unavailable } = await readInventorySources(TENANT, NOW);
		expect(unavailable.sort()).toEqual(["subscriptions", "websites"]);
		expect(input.usage).toEqual([]);
		expect(input.apps).toEqual([expect.objectContaining({ name: "ChatGPT", seconds: 60 })]);
	});

	it("leaves controller-only workloads out of the traces: they are not known to be AI", async () => {
		await readInventorySources(TENANT, NOW);
		const summary = direct.mock.calls.map(([p]) => p.query as string).find((q) => q.includes("shield360_agents_summary"));
		expect(summary).toContain("source != 'controller'");
	});
});

describe("how many reads run at once", () => {
	it("never runs more than the limit, and runs every task", async () => {
		const limit = concurrencyLimit(2);
		let active = 0;
		let peak = 0;
		const task = (value: number) => async () => {
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active -= 1;
			return value;
		};
		const results = await Promise.all([1, 2, 3, 4, 5].map((n) => limit(task(n))));
		expect(results).toEqual([1, 2, 3, 4, 5]);
		expect(peak).toBe(2);
	});

	it("lets the next task run when one fails", async () => {
		const limit = concurrencyLimit(1);
		const failed = limit(async () => {
			throw new Error("no");
		});
		await expect(failed).rejects.toThrow("no");
		await expect(limit(async () => "ok")).resolves.toBe("ok");
	});

	it("keeps a tenant's scan to a few ClickHouse reads at a time", async () => {
		expect(INVENTORY_READ_CONCURRENCY).toBeLessThanOrEqual(4);
		let active = 0;
		let peak = 0;
		const slow = async () => {
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 2));
			active -= 1;
			return { data: [], err: null };
		};
		(intelligenceDataCollector as jest.Mock).mockImplementation(slow);
		(dataCollector as jest.Mock).mockImplementation(slow);
		await readInventorySources(TENANT, NOW);
		// Each limited read may itself make a few queries (key hygiene makes six),
		// but never all of a tenant's reads at once.
		expect(peak).toBeLessThan(14);
	});
});
