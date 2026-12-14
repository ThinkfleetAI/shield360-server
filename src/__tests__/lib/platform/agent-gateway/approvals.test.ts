/**
 * @jest-environment node
 */
// SHIELD: Copilot integration — approvals before risky gateway tool calls.

jest.mock("@/lib/prisma", () => {
	const { fakeModel } = require("../../../fixtures/copilot-db");
	return {
		__esModule: true,
		default: {
			agentIdentity: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}), count: jest.fn() },
			agentGrant: { findMany: jest.fn() },
			toolResource: { findMany: jest.fn(), findFirst: jest.fn() },
			gatewayApprovalRule: fakeModel({ enabled: true, agentIds: [], channelIds: [], expiresMinutes: 60 }),
			gatewayApproval: fakeModel({ status: "pending", reason: "", decidedByUserId: null, decidedVia: null, decidedAt: null, usedAt: null, requestedByUserId: null }),
			alertChannel: { count: jest.fn() },
			// SHIELD: Shield Protect — observe mode, no policies, an in-memory ledger.
			...require("../../../fixtures/protect-db").protectModels(),
		},
	};
});
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/platform/agent-gateway/mcp-client", () => ({ callRemoteTool: jest.fn(), listRemoteTools: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/resources", () => ({
	remoteServerFor: jest.fn().mockResolvedValue({ url: "https://mcp.example", headers: {}, allowHttp: false, allowPrivateNetwork: false }),
	catalogOf: (row: { toolCatalog: unknown }) => (Array.isArray(row.toolCatalog) ? row.toolCatalog : []),
	apiTargetFor: jest.fn(),
	networkOf: () => ({ allowHttp: false, allowPrivateNetwork: false }),
}));
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }),
}));
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: jest.fn().mockResolvedValue(undefined),
	organisationOfConfig: jest.fn().mockResolvedValue("org-a"),
}));
jest.mock("@/lib/rbac/organisation", () => ({ permissionsForUserInOrganisation: jest.fn() }));
// SHIELD: agent authorization — allowed here; this suite is about approvals.
jest.mock("@/lib/platform/agent-authorization/enforce", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/enforce"),
	authorizeGatewayCall: jest.fn().mockResolvedValue({ outcome: "allow", reason: "granted", dimension: "tool", message: "", policyVersion: "test", decisionId: null }),
}));
jest.mock("@/lib/platform/agent-gateway/approvals/notify", () => ({ notifyApproval: jest.fn().mockResolvedValue(1), approvalLink: () => null }));

import prisma from "@/lib/prisma";
import { writeAuditEvent } from "@/lib/audit/record";
import { permissionsForUserInOrganisation } from "@/lib/rbac/organisation";
import { callRemoteTool } from "@/lib/platform/agent-gateway/mcp-client";
import { notifyApproval } from "@/lib/platform/agent-gateway/approvals/notify";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { matchesPattern, normalisePattern, parseApprovalRule, ruleFor } from "@/lib/platform/agent-gateway/approvals/rules";
import { argsFingerprint, argsHash, canonicalJson, decideApproval, gateToolCall, summariseArgs } from "@/lib/platform/agent-gateway/approvals/requests";
import { slackApprovalMessage, slackCode, slackEscape, teamsApprovalCard } from "@/lib/platform/agent-gateway/approvals/cards";

process.env.NEXTAUTH_SECRET = "test-secret-for-approvals";

type Fake = { rows: Record<string, unknown>[]; create: jest.Mock; updateMany: jest.Mock };
const db = prisma as unknown as {
	agentIdentity: Record<string, jest.Mock>;
	agentGrant: Record<string, jest.Mock>;
	toolResource: Record<string, jest.Mock>;
	gatewayApprovalRule: Fake;
	gatewayApproval: Fake;
};

const AGENT = { id: "ag1", name: "copilot-studio-ops", tenantId: "tenant-a" };
const GITHUB = {
	id: "res1",
	databaseConfigId: "tenant-a",
	slug: "github",
	name: "GitHub",
	enabled: true,
	toolCatalog: [
		{ name: "delete_repository", description: "Delete a repository", inputSchema: { type: "object", properties: { repo: { type: "string" } } } },
		{ name: "list_pull_requests", description: "List pull requests", inputSchema: { type: "object" } },
	],
};

const call = (method: string, params: Record<string, unknown> = {}, agent: typeof AGENT & { userId?: string | null } = AGENT) =>
	handleGatewayMessage(agent, { jsonrpc: "2.0", id: 1, method, params }) as Promise<{
		result?: { content?: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };
	}>;

beforeEach(() => {
	jest.clearAllMocks();
	db.agentIdentity.findUnique.mockReset();
	db.gatewayApprovalRule.rows.length = 0;
	db.gatewayApproval.rows.length = 0;
	db.agentGrant.findMany.mockResolvedValue([{ resourceKind: "tool_resource", resourceId: "res1", tools: [], allTools: true }]);
	db.toolResource.findMany.mockResolvedValue([GITHUB]);
	db.toolResource.findFirst.mockResolvedValue(GITHUB);
	(callRemoteTool as jest.Mock).mockResolvedValue({ content: [{ type: "text", text: "deleted" }], isError: false });
	(permissionsForUserInOrganisation as jest.Mock).mockResolvedValue(["agent_access.write"]);
	db.gatewayApprovalRule.rows.push({ id: "rule1", databaseConfigId: "tenant-a", name: "Destructive GitHub", toolPatterns: ["github.delete_*"], agentIds: [], channelIds: ["ch1"], expiresMinutes: 60, enabled: true, createdAt: new Date() });
});

describe("rules", () => {
	it("parses a rule and refuses bad input", () => {
		expect(parseApprovalRule({ name: "x", toolPatterns: ["github.delete_*"] })[1]).toMatchObject({ expiresMinutes: 60, agentIds: [], enabled: true });
		expect(parseApprovalRule(null)[0]).toBeTruthy();
		expect(parseApprovalRule({ name: "x", toolPatterns: [] })[0]).toBeTruthy();
		expect(parseApprovalRule({ name: "x", toolPatterns: ["a b"] })[0]).toBeTruthy();
		expect(parseApprovalRule({ name: "x", toolPatterns: ["a"], expiresMinutes: 1 })[0]).toBeTruthy();
		expect(parseApprovalRule({ name: "x", toolPatterns: ["a"], agentIds: ["../x"] })[0]).toBeTruthy();
	});

	it("matches tool names by glob, and by agent when named", () => {
		expect(matchesPattern("github.delete_*", "github.delete_repository")).toBe(true);
		expect(matchesPattern("github.delete_*", "github.list_pull_requests")).toBe(false);
		expect(matchesPattern("github.delete_*", "githubXdelete_repository")).toBe(false);
		const rules = [{ toolPatterns: ["*"], agentIds: ["other"], enabled: true }];
		expect(ruleFor(rules, "ag1", "anything")).toBeNull();
		expect(ruleFor(rules, "other", "anything")).toBe(rules[0]);
		expect(ruleFor([{ ...rules[0], enabled: false }], "other", "anything")).toBeNull();
	});

	it("match a tool by its gateway name and by its Copilot name, so a rule cannot fail open", () => {
		const copilotRule = [{ toolPatterns: ["github__delete_*"], agentIds: [], enabled: true }];
		expect(ruleFor(copilotRule, "ag1", "github.delete_repo")).toBe(copilotRule[0]);
		expect(ruleFor(copilotRule, "ag1", "github.list_pull_requests")).toBeNull();
		const gatewayRule = [{ toolPatterns: ["github.delete_*"], agentIds: [], enabled: true }];
		expect(ruleFor(gatewayRule, "ag1", "github.delete_repo")).toBe(gatewayRule[0]);
		expect(ruleFor([{ toolPatterns: ["*__delete_repo"], agentIds: [], enabled: true }], "ag1", "github.delete_repo")).not.toBeNull();
	});

	it("are saved in the gateway form", () => {
		expect(normalisePattern("github__delete_*")).toBe("github.delete_*");
		expect(normalisePattern("github.delete_*")).toBe("github.delete_*");
		expect(normalisePattern("weird.name__x")).toBe("weird.name__x");
		expect(parseApprovalRule({ name: "x", toolPatterns: ["github__delete_*", "github.delete_*"] })[1]?.toolPatterns).toEqual(["github.delete_*"]);
	});

	it("written with Copilot names hold the call through the gateway", async () => {
		db.gatewayApprovalRule.rows[0].toolPatterns = ["github__delete_*"];
		const res = await call("tools/call", { name: "call_tool", arguments: { name: "github.delete_repository", arguments: { repo: "acme/legacy" } } });
		expect(res.result?.structuredContent).toMatchObject({ status: "pending_approval", tool: "github.delete_repository" });
		expect(callRemoteTool).not.toHaveBeenCalled();
		const viaCopilot = await call("tools/call", { name: "github__delete_repository", arguments: { repo: "acme/other" } });
		expect(viaCopilot.result?.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(callRemoteTool).not.toHaveBeenCalled();
	});
});

describe("arguments", () => {
	it("hash the same whatever the key order, and differently for other values", () => {
		expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
		expect(argsHash("t", "a", "x", { repo: "one" })).not.toBe(argsHash("t", "a", "x", { repo: "two" }));
		expect(argsHash("t", "a", "x", { repo: "one" })).not.toBe(argsHash("t", "b", "x", { repo: "one" }));
	});

	it("are shown to approvers masked and clipped, with what was clipped marked", () => {
		const { fields, omittedFields } = summariseArgs({ to: "ana.lima@acme.test", body: "x".repeat(500) });
		expect(fields[0].value).not.toContain("ana.lima@acme.test");
		expect(fields[0].truncated).toBeUndefined();
		expect(fields[1].value.length).toBeLessThanOrEqual(160);
		expect(fields[1].truncated).toBe(true);
		expect(omittedFields).toBe(0);
	});

	it("count the fields left out", () => {
		const args = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`f${i}`, i]));
		const { fields, omittedFields } = summariseArgs(args);
		expect(fields).toHaveLength(12);
		expect(omittedFields).toBe(3);
	});

	it("are one line each: newlines, control and bidi characters cannot fake another field", () => {
		const { fields } = summariseArgs({ "repo\nApproved by": "acme/x\n*Tool:* github.list\u202Eevil\r\nok" });
		for (const field of fields) expect(field.name + field.value).not.toMatch(/[\r\n\u202e]/);
		expect(fields[0].value).toContain("\u21b5");
	});

	it("are fingerprinted from the bound hash", () => {
		expect(argsFingerprint("3F9A04c17be2d815ffff")).toBe("3f9a-04c1-7be2-d815");
		expect(argsFingerprint(null)).toBe("");
	});
});

describe("the poll/retry contract through the gateway", () => {
	const args = { name: "github.delete_repository", arguments: { repo: "acme/legacy" } };

	it("holds a covered call, tells the agent, and posts the card once", async () => {
		const first = await call("tools/call", { name: "call_tool", arguments: args });
		expect(first.result?.isError).toBe(true);
		expect(first.result?.structuredContent).toMatchObject({ status: "pending_approval", tool: "github.delete_repository", retryAfterSeconds: 30 });
		expect(callRemoteTool).not.toHaveBeenCalled();
		expect(notifyApproval).toHaveBeenCalledTimes(1);
		expect(notifyApproval).toHaveBeenCalledWith("tenant-a", ["ch1"], expect.objectContaining({ tool: "github.delete_repository" }));
		// Retrying while it waits asks nobody again.
		const again = await call("tools/call", { name: "call_tool", arguments: args });
		expect(again.result?.structuredContent).toMatchObject({ status: "pending_approval", approvalId: first.result?.structuredContent?.approvalId });
		expect(notifyApproval).toHaveBeenCalledTimes(1);
		expect(db.gatewayApproval.rows).toHaveLength(1);
		expect(writeAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "agent_gateway.approval.request" }), expect.anything());
	});

	it("leaves calls no rule covers alone", async () => {
		const res = await call("tools/call", { name: "call_tool", arguments: { name: "github.list_pull_requests", arguments: {} } });
		expect(res.result?.isError).toBe(false);
		expect(db.gatewayApproval.rows).toHaveLength(0);
	});

	it("runs an approved call exactly once, and only with the approved arguments", async () => {
		const first = await call("tools/call", { name: "call_tool", arguments: args });
		const id = String(first.result?.structuredContent?.approvalId);
		await expect(decideApproval({ id, decision: "approve", userId: "approver", via: "web", tenantIds: ["tenant-a"] })).resolves.toMatchObject({ ok: true });

		// Other arguments are a different call, needing their own approval.
		const other = await call("tools/call", { name: "call_tool", arguments: { name: args.name, arguments: { repo: "acme/prod" } } });
		expect(other.result?.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(callRemoteTool).not.toHaveBeenCalled();

		const status = await call("tools/call", { name: "approval_status", arguments: { approvalId: id } });
		expect(status.result?.structuredContent).toMatchObject({ status: "approved" });

		const run = await call("tools/call", { name: "call_tool", arguments: args });
		expect(run.result?.isError).toBe(false);
		expect(callRemoteTool).toHaveBeenCalledTimes(1);
		// Used up: the next identical call asks again.
		const next = await call("tools/call", { name: "call_tool", arguments: args });
		expect(next.result?.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(callRemoteTool).toHaveBeenCalledTimes(1);
	});

	it("refuses a rejected call with the reason, without running it", async () => {
		const first = await call("tools/call", { name: "call_tool", arguments: args });
		const id = String(first.result?.structuredContent?.approvalId);
		await decideApproval({ id, decision: "reject", userId: "approver", via: "teams", reason: "Not during the freeze" });
		const res = await call("tools/call", { name: "call_tool", arguments: args });
		expect(res.result?.structuredContent).toMatchObject({ status: "rejected", reason: "Not during the freeze" });
		expect(res.result?.content?.[0].text).toMatch(/Not during the freeze/);
		expect(callRemoteTool).not.toHaveBeenCalled();
	});

	it("does not run a call whose rules cannot be read", async () => {
		(db.gatewayApprovalRule as unknown as { findMany: jest.Mock }).findMany.mockRejectedValueOnce(new Error("db down"));
		const res = await call("tools/call", { name: "call_tool", arguments: args });
		expect(res.result?.isError).toBe(true);
		expect(callRemoteTool).not.toHaveBeenCalled();
	});

	it("only lets the agent see its own approvals", async () => {
		const first = await call("tools/call", { name: "call_tool", arguments: args });
		const id = String(first.result?.structuredContent?.approvalId);
		const res = await call("tools/call", { name: "approval_status", arguments: { approvalId: id } }, { ...AGENT, id: "someone-else" });
		expect(res.result?.isError).toBe(true);
	});
});

describe("decisions", () => {
	async function pending(userId: string | null = null, repo = "x") {
		const result = await gateToolCall({ ...AGENT, userId }, "github.delete_repository", { repo });
		if (result.action !== "pending") throw new Error("expected pending");
		return result.approval.id;
	}

	it("need a member who may grant agent access", async () => {
		const id = await pending();
		(permissionsForUserInOrganisation as jest.Mock).mockResolvedValue(["dashboard.read"]);
		await expect(decideApproval({ id, decision: "approve", userId: "viewer", via: "slack" })).resolves.toMatchObject({ ok: false, reason: "not_allowed" });
		(permissionsForUserInOrganisation as jest.Mock).mockResolvedValue(null);
		await expect(decideApproval({ id, decision: "approve", userId: "stranger", via: "slack" })).resolves.toMatchObject({ ok: false, reason: "not_allowed" });
	});

	it("cannot be made by the person the agent acted for", async () => {
		const id = await pending("requester");
		await expect(decideApproval({ id, decision: "approve", userId: "requester", via: "web" })).resolves.toMatchObject({ ok: false, reason: "self_approval" });
	});

	it("cannot be made by the agent's creator when the agent acted for nobody", async () => {
		db.agentIdentity.findUnique.mockResolvedValue({ createdByUserId: "creator" });
		const id = await pending(null);
		await expect(decideApproval({ id, decision: "approve", userId: "creator", via: "slack" })).resolves.toMatchObject({ ok: false, reason: "self_approval" });
		expect(db.agentIdentity.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "ag1" } }));
		await expect(decideApproval({ id, decision: "approve", userId: "someone-else", via: "slack" })).resolves.toMatchObject({ ok: true });
	});

	it("from chat need an email on a company domain when the organization lists any", async () => {
		const id = await pending();
		const companyDomains = jest.fn().mockResolvedValue(["acme.test"]);
		await expect(
			decideApproval({ id, decision: "approve", userId: "a1", via: "teams", approverEmail: "a1@evil.test" }, new Date(), { companyDomains })
		).resolves.toMatchObject({ ok: false, reason: "untrusted_email" });
		expect(companyDomains).toHaveBeenCalledWith("org-a");
		await expect(
			decideApproval({ id, decision: "approve", userId: "a1", via: "teams", approverEmail: "a1@ACME.test" }, new Date(), { companyDomains })
		).resolves.toMatchObject({ ok: true });
	});

	it("from chat stand on the email match alone when no company domains are listed", async () => {
		const id = await pending();
		await expect(
			decideApproval({ id, decision: "approve", userId: "a1", via: "slack", approverEmail: "a1@anywhere.test" }, new Date(), { companyDomains: async () => [] })
		).resolves.toMatchObject({ ok: true });
	});

	it("are scoped to the environments the caller reaches", async () => {
		const id = await pending();
		await expect(decideApproval({ id, decision: "approve", userId: "approver", via: "teams", tenantIds: ["tenant-b"] })).resolves.toMatchObject({ ok: false, reason: "not_found" });
	});

	it("are made once, and not after the request lapses", async () => {
		const id = await pending();
		await expect(decideApproval({ id, decision: "approve", userId: "a1", via: "web" })).resolves.toMatchObject({ ok: true });
		await expect(decideApproval({ id, decision: "reject", userId: "a2", via: "web" })).resolves.toMatchObject({ ok: false, reason: "already_decided" });
		const late = await pending(null, "y");
		await expect(decideApproval({ id: late, decision: "approve", userId: "a1", via: "web" }, new Date(Date.now() + 2 * 3600_000))).resolves.toMatchObject({
			ok: false,
			reason: "expired",
		});
	});

	it("are audited with who decided and how", async () => {
		const id = await pending();
		await decideApproval({ id, decision: "approve", userId: "a1", via: "teams" });
		expect(writeAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "agent_gateway.approval.approve", metadata: expect.objectContaining({ via: "teams" }) }),
			expect.objectContaining({ actorType: "user", actorId: "a1", databaseConfigId: "tenant-a" })
		);
	});
});

describe("cards", () => {
	const approval = {
		id: "apr1",
		tool: "github.delete_repository",
		agentId: "ag1",
		agentName: "ops",
		requestedByUserId: null,
		status: "pending" as const,
		summary: [{ name: "repo", value: "acme/legacy" }],
		omittedFields: 0,
		argsFingerprint: "3f9a-04c1-7be2-d815",
		reason: "",
		decidedByUserId: null,
		decidedVia: null,
		decidedAt: null,
		expiresAt: new Date("2026-10-14T12:00:00Z"),
		createdAt: new Date("2026-10-14T11:00:00Z"),
	};

	it("Teams: Action.Execute buttons carrying only the approval id and the decision", () => {
		const card = teamsApprovalCard(approval, "https://app.example/agent-access") as { version: string; actions: { type: string; verb?: string; data?: unknown }[] };
		expect(card.version).toBe("1.4");
		const execute = card.actions.filter((a) => a.type === "Action.Execute");
		expect(execute.map((a) => a.data)).toEqual([{ approvalId: "apr1", decision: "approve" }, { approvalId: "apr1", decision: "reject" }]);
		const decided = teamsApprovalCard({ ...approval, status: "approved" }, null) as { actions?: unknown[] };
		expect(decided.actions).toBeUndefined();
	});

	const hostile = {
		...approval,
		agentName: "ops *bold* <!channel>",
		summary: [
			{ name: "repo*", value: "acme/x\u21b5*Tool:* github.list <https://evil.test|click> & `code`", truncated: true },
			{ name: "_n_", value: "~v~" },
		],
		omittedFields: 2,
	};
	type Rich = { type: string; text?: string; inlines?: { type: string; text: string }[] };

	it("Slack: escapes names and values, marks what was left out and shows the fingerprint", () => {
		expect(slackEscape("a & <b> c")).toBe("a &amp; &lt;b&gt; c");
		expect(slackCode("x`y")).toBe("`x\u02cby`");
		const message = slackApprovalMessage(hostile, null) as { text: string; blocks: { type: string; text?: { text: string }; elements?: { text: string }[] }[] };
		const all = JSON.stringify(message);
		expect(all).not.toContain("<!channel>");
		expect(all).not.toContain("<https://evil.test");
		const args = message.blocks[2].text?.text || "";
		expect(args).toContain("`repo*`");
		expect(args).toContain("&lt;https://evil.test|click&gt; &amp; \u02cbcode\u02cb");
		expect(args).toContain("`~v~`");
		expect(args).toContain("(value truncated)");
		expect(args).toContain("2 more fields not shown.");
		expect(args.split("\n")).toHaveLength(3);
		expect(all).toContain("Not every argument is shown in full");
		expect(all).toContain("Arguments fingerprint: 3f9a-04c1-7be2-d815");
		expect(message.text).not.toContain("<!channel>");
	});

	it("Slack: says so when lines do not fit in the message", () => {
		// Escaping grows "&" fivefold, so twelve full values cannot all fit in one section.
		const many = { ...approval, summary: Array.from({ length: 12 }, (_, i) => ({ name: `field${i}`, value: "&".repeat(160) })) };
		const message = slackApprovalMessage(many, null) as { blocks: { type: string; text?: { text: string } }[] };
		const args = message.blocks[2].text?.text || "";
		expect(args.length).toBeLessThan(3000);
		expect(args).toMatch(/\d+ more fields? not shown\./);
		expect(JSON.stringify(message)).toContain("Not every argument is shown in full");
	});

	it("Slack and Teams: a complete call carries no incomplete warning", () => {
		expect(JSON.stringify(slackApprovalMessage(approval, null))).not.toContain("Not every argument");
		expect(JSON.stringify(teamsApprovalCard(approval, null))).not.toContain("Not every argument");
	});

	it("Teams: arguments are TextRuns (never markdown), with markers and the fingerprint", () => {
		const card = teamsApprovalCard(hostile, null) as { body: Rich[] };
		expect(card.body.some((b) => b.type === "FactSet")).toBe(false);
		// Only the fixed title is a TextBlock; everything else is literal text.
		expect(card.body.filter((b) => b.type === "TextBlock").map((b) => b.text)).toEqual(["Shield360: agent action needs approval"]);
		const runs = card.body.flatMap((b) => b.inlines || []).map((r) => r.text);
		expect(runs).toContain("repo*: ");
		expect(runs).toContain("acme/x\u21b5*Tool:* github.list <https://evil.test|click> & `code`");
		expect(runs).toContain(" (value truncated)");
		expect(runs).toContain("2 more fields not shown.");
		expect(runs.join(" ")).toContain("Not every argument is shown in full");
		expect(runs).toContain("Arguments fingerprint: 3f9a-04c1-7be2-d815");
		expect(runs.every((t) => !/[\r\n]/.test(t))).toBe(true);
	});

	it("Slack: approve and reject buttons valued with the approval id", () => {
		const message = slackApprovalMessage(approval, null) as { blocks: { type: string; elements?: { action_id: string; value: string }[] }[] };
		const actions = message.blocks.find((b) => b.type === "actions");
		expect(actions?.elements?.map((e) => [e.action_id, e.value])).toEqual([
			["shield360_approval_approve", "apr1"],
			["shield360_approval_reject", "apr1"],
		]);
	});
});

describe("the Copilot profile", () => {
	it("lists Copilot-safe names and accepts calls by them, under the same approval rules", async () => {
		const list = (await handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { profile: "copilot" })) as {
			result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] };
		};
		const names = list.result.tools.map((t) => t.name);
		expect(names).toEqual(expect.arrayContaining(["find_tools", "approval_status", "github__delete_repository", "github__list_pull_requests"]));
		expect(names.every((n) => /^[A-Za-z0-9_-]{1,64}$/.test(n))).toBe(true);
		expect(list.result.tools.find((t) => t.name === "find_tools")?.annotations?.readOnlyHint).toBe(true);

		const listed = await call("tools/call", { name: "github__list_pull_requests", arguments: {} });
		expect(listed.result?.isError).toBe(false);
		const held = await call("tools/call", { name: "github__delete_repository", arguments: { repo: "acme/legacy" } });
		expect(held.result?.structuredContent).toMatchObject({ status: "pending_approval", tool: "github.delete_repository" });
	});
});
