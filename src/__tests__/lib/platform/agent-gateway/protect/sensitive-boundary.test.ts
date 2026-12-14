/**
 * @jest-environment node
 */
// SHIELD: gateway data protection and per-minute limits, through the gateway
// boundary end to end: off changes nothing; on, data the policy blocks stops
// a call's arguments (enforced) and withholds a result, data it masks is
// masked before the agent sees it, observe only records, and an unreadable
// policy is never read as "allow" in enforced mode.

process.env.NEXTAUTH_SECRET = "test-secret-for-sensitive-boundary";

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		agentIdentity: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}) },
		agentGrant: { findMany: jest.fn() },
		toolResource: { findMany: jest.fn(), findFirst: jest.fn() },
		gatewayApprovalRule: { findMany: async () => [] },
		...require("../../../../fixtures/protect-db").protectModels(),
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/platform/agent-gateway/mcp-client", () => ({ callRemoteTool: jest.fn(), listRemoteTools: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/resources", () => ({
	remoteServerFor: jest.fn().mockResolvedValue({ url: "https://mcp.example", headers: {}, allowHttp: false, allowPrivateNetwork: false }),
	catalogOf: (row: { toolCatalog: unknown }) => (Array.isArray(row.toolCatalog) ? row.toolCatalog : []),
	apiTargetFor: jest.fn(),
	networkOf: () => ({ allowHttp: false, allowPrivateNetwork: false }),
}));
jest.mock("@/lib/platform/agent-gateway/documents", () => ({ DocumentAccessDenied: class extends Error {}, listFolder: jest.fn(), readDocument: jest.fn(), searchDocuments: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }) }));
jest.mock("@/lib/platform/agent-authorization/enforce", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/enforce"),
	authorizeGatewayCall: jest.fn().mockResolvedValue({ outcome: "allow", reason: "granted", dimension: "tool", message: "", policyVersion: "test", decisionId: "dec_1" }),
}));
jest.mock("@/lib/platform/agent-authorization/gateway", () => ({ ...jest.requireActual("@/lib/platform/agent-authorization/gateway"), elevatedTools: jest.fn().mockResolvedValue(new Map()) }));
jest.mock("@/lib/security/injection/gateway", () => ({
	...jest.requireActual("@/lib/security/injection/gateway"),
	gatewayInjectionPolicy: jest.fn(async () => ({ mode: "off" })),
	checkForInjection: jest.fn(async () => ({ action: "pass" })),
}));
jest.mock("@/lib/platform/sequence-policies/gateway", () => ({
	...jest.requireActual("@/lib/platform/sequence-policies/gateway"),
	checkGatewaySequence: jest.fn(async () => ({ action: "pass", eventId: null })),
	recordGatewayResult: jest.fn(async () => undefined),
}));
jest.mock("@/lib/security/guard/check-policy", () => ({ guardCheckPolicy: jest.fn() }));

import prisma from "@/lib/prisma";
import { callRemoteTool } from "@/lib/platform/agent-gateway/mcp-client";
import { guardCheckPolicy } from "@/lib/security/guard/check-policy";
import { guardCheckPolicyOf } from "@/lib/security/guard/check";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { resetProtectSettings, type ProtectMode } from "@/lib/platform/agent-gateway/protect/mode";
import { windowStart } from "@/lib/platform/agent-gateway/protect/policies";

type Db = {
	agentGrant: Record<string, jest.Mock>;
	toolResource: Record<string, jest.Mock>;
	gatewayProtectSettings: Record<string, jest.Mock>;
	agentActionPolicy: Record<string, jest.Mock>;
	gatewayAction: { rows: Array<Record<string, unknown>> } & Record<string, jest.Mock>;
};
const db = prisma as unknown as Db;
const downstream = callRemoteTool as jest.Mock;

const AGENT = { id: "ag1", name: "ops", tenantId: "cfg_a" };
const KEY = "AKIAIOSFODNN7EXAMPLE";
const POLICY = guardCheckPolicyOf(
	{ proxyGuard: "off", proxyGuardKinds: { email: "mask", cloud_credential: "block" }, customDataKinds: [] },
	"tenant-key"
);
const CRM = {
	id: "res_crm",
	databaseConfigId: "cfg_a",
	slug: "crm",
	name: "CRM",
	enabled: true,
	toolCatalog: [{ name: "note", description: "Add a note", inputSchema: { type: "object", properties: { text: { type: "string" } } } }],
};

function setup(mode: ProtectMode, sensitiveData: "off" | "on") {
	resetProtectSettings();
	db.gatewayAction.rows.length = 0;
	db.gatewayProtectSettings.findUnique.mockResolvedValue({ mode, sensitiveData, updatedAt: new Date(), updatedByUserId: null });
	db.agentGrant.findMany.mockResolvedValue([{ resourceKind: "tool_resource", resourceId: "res_crm", tools: [], allTools: true, actions: ["read", "write", "delete"] }]);
	db.toolResource.findMany.mockResolvedValue([CRM]);
	db.toolResource.findFirst.mockResolvedValue(CRM);
	(guardCheckPolicy as jest.Mock).mockResolvedValue(POLICY);
}

type Answer = { result?: { content?: { text: string }[]; isError?: boolean } };
const note = (text: string) =>
	handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call_tool", arguments: { name: "crm.note", arguments: { text } } } }) as Promise<Answer>;
const textOf = (a: Answer) => (a.result?.content || []).map((c) => c.text).join("\n");
const returns = (text: string) => downstream.mockResolvedValue({ content: [{ type: "text", text }], isError: false });

beforeEach(() => {
	jest.clearAllMocks();
	db.agentActionPolicy.findMany.mockResolvedValue([]);
});

describe("off", () => {
	it("changes nothing, even in enforced mode", async () => {
		setup("enforced", "off");
		returns(`owner ana@example.com, key ${KEY}`);
		const res = await note(`key ${KEY}`);
		expect(downstream).toHaveBeenCalledTimes(1);
		expect(textOf(res)).toContain("ana@example.com");
		expect(textOf(res)).toContain(KEY);
		expect(guardCheckPolicy).not.toHaveBeenCalled();
	});
});

describe("on, enforced", () => {
	it("refuses arguments carrying data the policy blocks, before the service hears of it", async () => {
		setup("enforced", "on");
		const res = await note(`here is the key ${KEY}`);
		expect(res.result?.isError).toBe(true);
		expect(textOf(res)).toMatch(/policy blocks \(cloud_credential\)/);
		expect(downstream).not.toHaveBeenCalled();
	});

	it("never masks arguments: data the policy only masks is sent as given", async () => {
		setup("enforced", "on");
		returns("ok");
		await note("email ana@example.com");
		expect(downstream.mock.calls[0][2]).toEqual({ text: "email ana@example.com" });
	});

	it("masks data in a result before the agent sees it", async () => {
		setup("enforced", "on");
		returns("the owner is ana@example.com");
		const res = await note("who owns this?");
		expect(res.result?.isError).toBe(false);
		expect(textOf(res)).not.toContain("ana@example.com");
		expect(textOf(res)).toContain("the owner is");
	});

	it("withholds a result holding blocked data, says why, and records it on the action", async () => {
		setup("enforced", "on");
		returns(`config: ${KEY}`);
		const res = await note("show config");
		expect(downstream).toHaveBeenCalledTimes(1);
		expect(res.result?.isError).toBe(true);
		expect(textOf(res)).not.toContain(KEY);
		expect(textOf(res)).toMatch(/withheld/);
		const action = db.gatewayAction.rows[0];
		expect(action.status).toBe("succeeded");
		expect(JSON.stringify(action.reasonCodes)).toContain("sensitive:result:cloud_credential");
		expect(JSON.stringify(db.gatewayAction.rows)).not.toContain(KEY);
	});

	it("refuses when the policy cannot be read, rather than reading it as allow", async () => {
		setup("enforced", "on");
		(guardCheckPolicy as jest.Mock).mockRejectedValue(new Error("db down"));
		const res = await note("anything");
		expect(res.result?.isError).toBe(true);
		expect(downstream).not.toHaveBeenCalled();
	});
});

describe("on, observe and warn", () => {
	it("observe runs the call and returns the result as it came, recording what it found", async () => {
		setup("observe", "on");
		returns(`config: ${KEY}, owner ana@example.com`);
		const res = await note(`key ${KEY}`);
		expect(downstream).toHaveBeenCalledTimes(1);
		expect(textOf(res)).toContain(KEY);
		expect(textOf(res)).toContain("ana@example.com");
		// Written when the action opens (arguments), then appended when it finishes (result).
		expect(JSON.stringify(db.gatewayAction.create.mock.calls[0][0].data.reasonCodes)).toContain("sensitive:args:cloud_credential");
		const finished = db.gatewayAction.updateMany.mock.calls.at(-1)![0].data.reasonCodes;
		expect(finished).toEqual({ push: ["sensitive:result:cloud_credential", "sensitive:result_mask:email"] });
	});

	it("observe still runs when the policy cannot be read", async () => {
		setup("observe", "on");
		(guardCheckPolicy as jest.Mock).mockRejectedValue(new Error("db down"));
		returns("ok");
		const res = await note("anything");
		expect(res.result?.isError).toBe(false);
		expect(downstream).toHaveBeenCalledTimes(1);
	});

	it("warn masks the result, blocked data included, and tells the agent", async () => {
		setup("warn", "on");
		returns(`config: ${KEY}`);
		const res = await note("show config");
		expect(res.result?.isError).toBe(false);
		expect(textOf(res)).not.toContain(KEY);
		expect(textOf(res)).toMatch(/sensitive:result:cloud_credential/);
	});
});

describe("per-minute limits", () => {
	it("a minute window starts on the minute", () => {
		expect(windowStart("minute", new Date("2026-11-04T12:34:56.789Z")).toISOString()).toBe("2026-11-04T12:34:00.000Z");
	});

	it("a count limit per minute is a rate limit, enforced before the call runs", async () => {
		setup("enforced", "off");
		returns("ok");
		db.agentActionPolicy.findMany.mockResolvedValue([
			{
				id: "pol_rate",
				databaseConfigId: "cfg_a",
				name: "Two notes a minute",
				priority: 1,
				enabled: true,
				toolPatterns: ["crm.*"],
				agentIds: [],
				conditions: [],
				effect: "allow",
				limits: [{ kind: "count", window: "minute", max: 2, scope: "agent" }],
				approvalChannelIds: [],
				approvalExpiresMinutes: 60,
				updatedAt: new Date(),
			},
		]);
		expect((await note("one")).result?.isError).toBe(false);
		expect((await note("two")).result?.isError).toBe(false);
		const third = await note("three");
		expect(third.result?.isError).toBe(true);
		expect(textOf(third)).toMatch(/limit of 2 calls a minute/);
		expect(downstream).toHaveBeenCalledTimes(2);
	});
});
