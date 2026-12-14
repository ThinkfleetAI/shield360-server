/**
 * @jest-environment node
 *
 * SHIELD: agent data gateway through the MCP gateway. data.describe and
 * data.query are in an agent's catalog only while it holds an enabled data
 * authorization in its own tenant; a call runs the governed query as that
 * agent, in that tenant, and a refusal comes back as a tool error.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		agentIdentity: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}) },
		agentGrant: { findMany: jest.fn().mockResolvedValue([]) },
		toolResource: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
		// SHIELD: Copilot integration — no approval rules.
		gatewayApprovalRule: { findMany: async () => [] },
		dataAuthorization: { count: jest.fn(), findMany: jest.fn() },
		dataDictionaryTable: { findMany: jest.fn() },
		// SHIELD: Shield Protect — observe mode, no policies, an in-memory ledger.
		...require("../../../fixtures/protect-db").protectModels(),
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }), connectorReadDataCollector: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/mcp-client", () => ({ callRemoteTool: jest.fn(), listRemoteTools: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/documents", () => ({
	DocumentAccessDenied: class extends Error {},
	listFolder: jest.fn(),
	readDocument: jest.fn(),
	searchDocuments: jest.fn(),
}));
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }),
}));
jest.mock("@/lib/platform/data-gateway/run", () => ({ runGovernedQuery: jest.fn() }));

// SHIELD: agent authorization — decided and tested in agent-authorization/*; allowed here so these tests keep to the gateway.
jest.mock("@/lib/platform/agent-authorization/enforce", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/enforce"),
	authorizeGatewayCall: jest.fn().mockResolvedValue({ outcome: "allow", reason: "granted", dimension: "tool", message: "", policyVersion: "test", decisionId: null }),
	authorizeDataRead: jest.fn().mockResolvedValue({ outcome: "allow", reason: "data_authorized", dimension: "data", message: "", policyVersion: "test", decisionId: null }),
}));
jest.mock("@/lib/platform/agent-authorization/gateway", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/gateway"),
	elevatedTools: jest.fn().mockResolvedValue(new Map()),
}));
import prisma from "@/lib/prisma";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { runGovernedQuery } from "@/lib/platform/data-gateway/run";

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const AGENT = { id: "ag1", name: "support-assistant", tenantId: "tenant-a" };

const call = (method: string, params: Record<string, unknown> = {}) =>
	handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method, params }) as Promise<{
		result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[] };
	}>;

beforeEach(() => {
	jest.clearAllMocks();
	db.dataDictionaryTable.findMany.mockResolvedValue([
		{ id: "t1", tableName: "customers", description: "", owner: "", updatedAt: new Date(), columns: [{ name: "email", type: "String", dataClass: "pii", confirmed: true }, { name: "region", type: "String", dataClass: "customer", confirmed: true }] },
	]);
	db.dataAuthorization.findMany.mockResolvedValue([
		{ id: "a1", name: "Support", agentId: "ag1", purposes: ["customer support"], tables: ["customers"], clearClasses: ["customer"], maskedClasses: ["pii"], deniedFields: [], rowFilter: null, maxRows: 25, aggregateOnly: false, enabled: true, updatedAt: new Date() },
	]);
});

it("offers no data tools without an enabled authorization", async () => {
	db.dataAuthorization.count.mockResolvedValue(0);
	const listed = await call("tools/list");
	expect(listed.result?.tools?.map((t) => t.name)).not.toContain("data.query");
	const res = await call("tools/call", { name: "data.query", arguments: { table: "customers", purpose: "customer support" } });
	expect(res.result?.isError).toBe(true);
	expect(runGovernedQuery).not.toHaveBeenCalled();
	expect(db.dataAuthorization.count).toHaveBeenCalledWith({ where: { databaseConfigId: "tenant-a", agentId: "ag1", enabled: true } });
});

it("lists the data tools and describes what the agent may read, field by field", async () => {
	db.dataAuthorization.count.mockResolvedValue(1);
	const listed = await call("tools/list");
	expect(listed.result?.tools?.map((t) => t.name)).toEqual(expect.arrayContaining(["data.describe", "data.query"]));
	const described = await call("tools/call", { name: "data.describe", arguments: {} });
	const body = JSON.parse(described.result?.content?.[0]?.text || "[]");
	expect(body[0].tables[0].fields).toEqual([
		expect.objectContaining({ name: "email", access: "masked", dataClass: "pii" }),
		expect.objectContaining({ name: "region", access: "clear" }),
	]);
	expect(db.dataAuthorization.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "tenant-a", agentId: "ag1" } }));
});

it("runs data.query as the agent in its own tenant, and reports a refusal as a tool error", async () => {
	db.dataAuthorization.count.mockResolvedValue(1);
	(runGovernedQuery as jest.Mock).mockResolvedValue({ rows: [], receipt: { outcome: "denied", reason: "nope" } });
	const args = { table: "customers", purpose: "marketing" };
	const res = await call("tools/call", { name: "data.query", arguments: args });
	expect(runGovernedQuery).toHaveBeenCalledWith({ tenantId: "tenant-a", agentId: "ag1", agentName: "support-assistant", channel: "mcp" }, args);
	expect(res.result?.isError).toBe(true);
	expect(res.result?.content?.[0]?.text).toContain("nope");
});
