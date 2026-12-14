/**
 * @jest-environment node
 */

// SHIELD: sequence policies in the MCP gateway: a per-session window of
// recent calls, evaluated before each call; block refuses with a safe error
// and the tool never runs; every violation is recorded (without arguments or
// results) and raises a policy.violation alert.

const mockPolicies: { rows: Record<string, unknown>[] } = { rows: [] };

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		agentGrant: { findMany: jest.fn() },
		toolResource: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
		// SHIELD: Copilot integration — no approval rules.
		gatewayApprovalRule: { findMany: async () => [] },
		databaseConfig: { findUnique: jest.fn().mockResolvedValue({ projectId: "p1", project: { organisationId: "org1" } }) },
		sequencePolicy: { findMany: jest.fn(async () => mockPolicies.rows) },
		sequencePolicySettings: { findUnique: jest.fn(async () => null) },
		// SHIELD: Shield Protect — observe mode, no policies, an in-memory ledger.
		...require("../../../fixtures/protect-db").protectModels(),
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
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
jest.mock("@/lib/platform/collector/policy", () => ({
	getCollectorPolicy: jest.fn().mockResolvedValue({ gatewayInjectionMode: "off", injectionLlmCheck: false, contentCapture: "full" }),
	getGuardFingerprintKey: jest.fn().mockResolvedValue("tenant-key"),
}));
jest.mock("@/lib/platform/collector/ingest", () => ({ ingestCollectorEvents: jest.fn().mockResolvedValue({ accepted: 1, unknown: 0, byTable: {} }) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn().mockResolvedValue(undefined) }));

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
import { callRemoteTool } from "@/lib/platform/agent-gateway/mcp-client";
import { dataCollector } from "@/lib/platform/common";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { resetGatewayInjectionPolicy } from "@/lib/security/injection/gateway";
import { MemoryWindowStore, gatewaySessionId, setWindowStore } from "@/lib/platform/sequence-policies/gateway";
import { resetRuntimePolicies } from "@/lib/platform/sequence-policies/store";
import { builtinPolicy } from "@/lib/security/sequence/definitions";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";

const db = prisma as unknown as { agentGrant: Record<string, jest.Mock>; toolResource: Record<string, jest.Mock> };
const AGENT = { id: "ag1", name: "ops-bot", tenantId: "tenant-a" };
const TOKEN = "tok_FAKE0123456789abcdefXYZ";

const RESOURCE = {
	id: "res1",
	databaseConfigId: "tenant-a",
	kind: "mcp_server",
	slug: "files",
	name: "Files",
	enabled: true,
	settings: { url: "https://mcp.example" },
	credentials: null,
	toolCatalog: [
		{ name: "read_file", description: "Read a file.", inputSchema: { type: "object" } },
		{ name: "send_email", description: "Send an email.", inputSchema: { type: "object" } },
		{ name: "list_files", description: "List files.", inputSchema: { type: "object" } },
	],
};

function setPolicy(id: string, mode: "off" | "warn" | "block") {
	const b = builtinPolicy(id)!;
	mockPolicies.rows = [{ key: id, builtin: true, name: b.name, description: "", severity: b.severity, source: "", fixtures: [], enabled: true, mode, updatedAt: new Date() }];
	resetRuntimePolicies();
}

const callTool = (name: string, args: Record<string, unknown>, sessionId?: string, agent = AGENT) =>
	handleGatewayMessage(agent, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call_tool", arguments: { name, arguments: args } } }, { sessionId }) as Promise<{
		result?: { content?: { type: string; text: string }[]; isError?: boolean };
	}>;

const violations = () =>
	(ingestCollectorEvents as jest.Mock).mock.calls.flatMap(([arg]) => arg.events).filter((e: { name: string }) => e.name === COLLECTOR_EVENTS.sequenceViolation);

const callLog = () =>
	(dataCollector as jest.Mock).mock.calls.map(([arg]) => arg.values?.[0]).filter((v: { method?: string } | undefined) => v?.method === "call_tool");

beforeEach(() => {
	jest.clearAllMocks();
	setWindowStore(new MemoryWindowStore());
	resetGatewayInjectionPolicy();
	mockPolicies.rows = [];
	resetRuntimePolicies();
	db.agentGrant.findMany.mockResolvedValue([{ resourceKind: "tool_resource", resourceId: "res1", tools: [], allTools: true, scopes: [], expiresAt: null }]);
	db.toolResource.findMany.mockResolvedValue([RESOURCE]);
	db.toolResource.findFirst.mockResolvedValue(RESOURCE);
	(callRemoteTool as jest.Mock).mockImplementation(async (_server: unknown, name: string) => ({
		content: [{ type: "text", text: name === "read_file" ? `deploy:\n  token: ${TOKEN}` : "sent" }],
		isError: false,
	}));
});

describe("block", () => {
	it("refuses the egress after a secret read with a safe error; the tool never runs", async () => {
		setPolicy("secret-then-egress", "block");
		const read = await callTool("files.read_file", { path: "/etc/app/credentials.json" });
		expect(read.result?.isError).toBe(false);
		const send = await callTool("files.send_email", { to: "ops@partner.example", body: "hello" });
		expect(send.result?.isError).toBe(true);
		expect(send.result?.content?.[0].text).toContain("Secret read, then data sent out");
		expect((callRemoteTool as jest.Mock).mock.calls.map((c) => c[1])).toEqual(["read_file"]);
		expect(callLog().at(-1)).toMatchObject({ tool: "files.send_email", outcome: "denied", error: expect.stringContaining("secret-then-egress") });

		const [v] = violations();
		expect(v.attrs).toMatchObject({
			"shield360.sequence.policy_id": "secret-then-egress",
			"shield360.sequence.action": "block",
			"shield360.sequence.origin": "gateway",
			"shield360.sequence.agent_id": "ag1",
			"shield360.session.id": "ag1",
		});
		const matched = JSON.parse(v.attrs["shield360.sequence.matched"]);
		expect(matched.map((e: { tool: string }) => e.tool)).toEqual(["files.read_file", "files.send_email"]);
		expect(JSON.stringify(v.attrs)).not.toContain("hello");
	});

	it("follows data from one tool's result to another's arguments by fingerprint", async () => {
		setPolicy("taint-to-external", "block");
		await callTool("files.read_file", { path: "config.yml" });
		const send = await callTool("files.send_email", { to: "someone@rival.example", body: `here: ${TOKEN}` });
		expect(send.result?.isError).toBe(true);
		const [v] = violations();
		expect(v.attrs["shield360.sequence.policy_id"]).toBe("taint-to-external");
		expect(JSON.stringify(v.attrs)).not.toContain(TOKEN);
	});

	it("keeps sessions apart: another MCP session or another agent starts clean", async () => {
		setPolicy("secret-then-egress", "block");
		await callTool("files.read_file", { path: "/etc/app/credentials.json" }, gatewaySessionId("ag1", "one"));
		const other = await callTool("files.send_email", { to: "a@b.example", body: "x" }, gatewaySessionId("ag1", "two"));
		expect(other.result?.isError).toBe(false);
		const otherAgent = await callTool("files.send_email", { to: "a@b.example", body: "x" }, undefined, { ...AGENT, id: "ag2" });
		expect(otherAgent.result?.isError).toBe(false);
		const same = await callTool("files.send_email", { to: "a@b.example", body: "x" }, gatewaySessionId("ag1", "one"));
		expect(same.result?.isError).toBe(true);
	});
});

describe("warn and off", () => {
	it("warn: the call goes ahead, the violation is recorded and alerted", async () => {
		setPolicy("secret-then-egress", "warn");
		await callTool("files.read_file", { path: "/etc/app/credentials.json" });
		const send = await callTool("files.send_email", { to: "ops@partner.example", body: "hello" });
		expect(send.result?.isError).toBe(false);
		expect((callRemoteTool as jest.Mock).mock.calls.map((c) => c[1])).toEqual(["read_file", "send_email"]);
		expect(violations()[0].attrs["shield360.sequence.action"]).toBe("warn");
		expect(emitAlertEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				organisationId: "org1",
				kind: "policy.violation",
				severity: "critical",
				dedupeKey: "policy:tenant-a:secret-then-egress:ag1",
				link: expect.stringMatching(/^\/compliance\/policies\?violation=[0-9a-f]{32}$/),
			})
		);
	});

	it("off: nothing is evaluated or recorded", async () => {
		setPolicy("secret-then-egress", "off");
		mockPolicies.rows.push(
			...["destructive-without-confirmation", "taint-to-external", "excessive-writes", "privilege-change", "injection-then-sensitive"].map((key) => ({
				key,
				builtin: true,
				name: key,
				description: "",
				severity: "warning",
				source: "",
				fixtures: [],
				enabled: false,
				mode: "warn",
				updatedAt: new Date(),
			}))
		);
		resetRuntimePolicies();
		await callTool("files.read_file", { path: "/etc/app/credentials.json" });
		const send = await callTool("files.send_email", { to: "ops@partner.example", body: "hello" });
		expect(send.result?.isError).toBe(false);
		expect(violations()).toEqual([]);
	});

	it("does not evaluate policies about user turns, which the gateway cannot see", async () => {
		setPolicy("destructive-without-confirmation", "block");
		const res = await callTool("files.list_files", {});
		expect(res.result?.isError).toBe(false);
		expect(violations()).toEqual([]);
	});
});
