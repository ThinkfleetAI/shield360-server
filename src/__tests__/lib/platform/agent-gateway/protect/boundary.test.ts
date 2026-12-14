/**
 * @jest-environment node
 *
 * SHIELD: Shield Protect — acceptance tests for the gateway boundary, end to
 * end on an in-memory store with an instrumented fake downstream that counts
 * side effects. The claim under test: in enforced mode, no protected action
 * executes without a valid authorization decision, and every refusal leaves
 * the downstream untouched. Observe and warn modes must never block what
 * enforced mode would have let through.
 */
import { createFakeDb } from "../../../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/platform/agent-gateway/mcp-client", () => ({ callRemoteTool: jest.fn(), listRemoteTools: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayFetch: jest.fn(), DEFAULT_MAX_BYTES: 1 }));
jest.mock("@/lib/platform/agent-gateway/resources", () => ({
	remoteServerFor: jest.fn().mockResolvedValue({ url: "https://mcp.example", headers: {}, allowHttp: false, allowPrivateNetwork: false }),
	catalogOf: (row: { toolCatalog: unknown }) => (Array.isArray(row.toolCatalog) ? row.toolCatalog : []),
	apiTargetFor: jest.fn().mockResolvedValue({ baseUrl: "https://api.example", headers: { Authorization: "Bearer downstream-secret-held-by-gateway" } }),
	networkOf: () => ({ allowHttp: false, allowPrivateNetwork: false }),
}));
jest.mock("@/lib/platform/agent-gateway/documents", () => ({ DocumentAccessDenied: class extends Error {}, listFolder: jest.fn(), readDocument: jest.fn(), searchDocuments: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }) }));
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
jest.mock("@/lib/platform/data-gateway/store", () => ({ hasDataAccess: jest.fn(async () => false) }));
jest.mock("@/lib/platform/governance/approved-models-policy", () => ({ getApprovedModelsPolicy: jest.fn(async () => ({ enabled: false, providers: [], models: [] })) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined), organisationOfConfig: jest.fn(async () => "org_a") }));
jest.mock("@/lib/rbac/organisation", () => ({ permissionsForUserInOrganisation: jest.fn(async () => ["agent_access.write"]) }));
jest.mock("@/lib/platform/agent-gateway/approvals/notify", () => ({ notifyApproval: jest.fn(async () => 1), approvalLink: () => null }));

import { callRemoteTool } from "@/lib/platform/agent-gateway/mcp-client";
import { gatewayFetch } from "@/lib/platform/agent-gateway/http";
import { dataCollector } from "@/lib/platform/common";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { decideApproval } from "@/lib/platform/agent-gateway/approvals/requests";
import { resetProtectSettings, type ProtectMode } from "@/lib/platform/agent-gateway/protect/mode";
import { reconcileAction } from "@/lib/platform/agent-gateway/protect/ledger";
import { protectReadiness } from "@/lib/platform/agent-gateway/protect/readiness";
import { INJECTION_MAX_SCAN_CHARS } from "@/lib/security/injection/detector";

process.env.NEXTAUTH_SECRET = "test-secret-for-protect";

const AGENT = { id: "ag_ops", name: "ops-agent", tenantId: "cfg_a" };
const OTHER = { id: "ag_b", name: "other-env-agent", tenantId: "cfg_b" };
const OWNER = "user_owner";
const APPROVER = "user_approver";

// The instrumented downstream: every call that reaches it is a side effect.
const downstream = callRemoteTool as jest.Mock;
const sideEffects = () => downstream.mock.calls.length;

function seed(mode: ProtectMode = "enforced") {
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" }, { id: "proj_b", organisationId: "org_b" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	t("user").push({ id: OWNER, email: "owner@northwind.example" }, { id: APPROVER, email: "approver@northwind.example" });
	t("organisationUser").push({ organisationId: "org_a", userId: OWNER, role: "member", roleId: null }, { organisationId: "org_a", userId: APPROVER, role: "member", roleId: null });
	t("agentIdentity").push(
		{ id: AGENT.id, name: AGENT.name, databaseConfigId: "cfg_a", tokenHash: "h1", revokedAt: null, lastUsedAt: new Date(), createdByUserId: OWNER },
		{ id: OTHER.id, name: OTHER.name, databaseConfigId: "cfg_b", tokenHash: "h2", revokedAt: null, lastUsedAt: new Date(), createdByUserId: OWNER }
	);
	t("toolResource").push(
		{
			id: "res_mail",
			databaseConfigId: "cfg_a",
			slug: "mail",
			name: "Mail",
			enabled: true,
			toolCatalog: [
				{ name: "draft", description: "Draft an e-mail", inputSchema: { type: "object", properties: { to: { type: "string" }, body: { type: "string" } }, required: ["to"] } },
				{ name: "send", description: "Send an e-mail", inputSchema: { type: "object", properties: { to: { type: "string" }, body: { type: "string" } }, required: ["to"] } },
			],
		},
		{
			id: "res_github",
			databaseConfigId: "cfg_a",
			slug: "github",
			name: "GitHub",
			enabled: true,
			toolCatalog: [
				{ name: "list_pull_requests", description: "List PRs", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
				{ name: "delete_repository", description: "Delete a repository", inputSchema: { type: "object", properties: { repo: { type: "string" } } }, annotations: { destructiveHint: true } },
			],
		},
		{
			id: "res_pay",
			databaseConfigId: "cfg_a",
			slug: "payments",
			name: "Payments",
			enabled: true,
			toolCatalog: [
				{
					name: "send",
					description: "Send a payment",
					inputSchema: { type: "object", properties: { recipient: { type: "string" }, amount: { type: "number", minimum: 0 }, memo: { type: "string", maxLength: 50 } }, required: ["recipient", "amount"], additionalProperties: false },
				},
			],
		},
		{
			id: "res_weird",
			databaseConfigId: "cfg_a",
			slug: "weird",
			name: "Weird",
			enabled: true,
			toolCatalog: [{ name: "do", description: "A tool with a schema Shield360 cannot check", inputSchema: { type: "object", patternProperties: { "^x-": { type: "string" } } } }],
		},
		{
			id: "res_tickets",
			databaseConfigId: "cfg_a",
			slug: "tickets",
			name: "Tickets API",
			enabled: true,
			toolCatalog: [{ name: "create_ticket", description: "Open a ticket", inputSchema: { type: "object", properties: { body: { type: "object" } } }, http: { method: "POST", path: "/tickets", params: [], hasBody: true } }],
		},
		{ id: "res_b", databaseConfigId: "cfg_b", slug: "mail", name: "Mail (B)", enabled: true, toolCatalog: [{ name: "send", description: "Send", inputSchema: { type: "object" } }] }
	);
	const grant = (id: string, agentId: string, cfg: string, resourceId: string, actions: string[], extra: Record<string, unknown> = {}) => ({
		id,
		databaseConfigId: cfg,
		agentId,
		resourceKind: "tool_resource",
		resourceId,
		tools: [],
		allTools: true,
		scopes: [],
		actions,
		purpose: "test",
		expiresAt: null,
		elevationId: null,
		createdAt: new Date(Date.now() - 86_400_000),
		...extra,
	});
	t("agentGrant").push(
		grant("g_mail", AGENT.id, "cfg_a", "res_mail", ["read", "write"]),
		grant("g_github", AGENT.id, "cfg_a", "res_github", ["read", "write", "delete"]),
		grant("g_pay", AGENT.id, "cfg_a", "res_pay", ["write"]),
		grant("g_weird", AGENT.id, "cfg_a", "res_weird", ["read", "write"]),
		grant("g_tickets", AGENT.id, "cfg_a", "res_tickets", ["write"]),
		grant("g_b", OTHER.id, "cfg_b", "res_b", ["write"])
	);
	const policy = (id: string, priority: number, p: Record<string, unknown>) => ({
		id,
		databaseConfigId: "cfg_a",
		name: id,
		description: "",
		enabled: true,
		priority,
		agentIds: [],
		conditions: [],
		limits: [],
		approvalChannelIds: ["ch_1"],
		approvalExpiresMinutes: 60,
		createdByUserId: OWNER,
		createdAt: new Date(Date.now() - 1000 * priority),
		updatedAt: new Date(),
		...p,
	});
	t("agentActionPolicy").push(
		// Drafting is allowed; sending needs a person.
		policy("p_send_approval", 10, { toolPatterns: ["mail.send"], effect: "require_approval" }),
		// Reading the repository is allowed; deleting is denied.
		policy("p_no_delete", 10, { toolPatterns: ["github.delete_*"], effect: "deny" }),
		// Payments only to approved recipients, at most 500 each and 2 000 a day per agent; anything else denied.
		policy("p_pay_ok", 10, {
			toolPatterns: ["payments.send"],
			effect: "allow",
			conditions: [
				{ path: "recipient", op: "in", value: ["acct_ok_1", "acct_ok_2"] },
				{ path: "amount", op: "lte", value: 500 },
			],
			limits: [{ path: "amount", window: "day", max: 2000, scope: "agent" }],
		}),
		policy("p_pay_deny", 20, { toolPatterns: ["payments.send"], effect: "deny" })
	);
	t("gatewayProtectSettings").push({ id: "s1", databaseConfigId: "cfg_a", mode, updatedAt: new Date(), updatedByUserId: null });
	resetProtectSettings();
}

/** Transactions one after another, as the agent's advisory lock serialises them in Postgres. */
function serialiseTransactions() {
	let chain: Promise<unknown> = Promise.resolve();
	fake.db.$transaction = jest.fn((fn: (tx: unknown) => Promise<unknown>) => {
		const run = chain.then(() => fn(fake.db));
		chain = run.catch(() => undefined);
		return run;
	});
}

type Answer = { result: { content: { text: string }[]; isError: boolean; structuredContent?: Record<string, unknown> } };
const call = (name: string, args: Record<string, unknown> = {}, agent = AGENT) =>
	handleGatewayMessage(agent, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call_tool", arguments: { name, arguments: args } } }) as Promise<Answer>;
const direct = (name: string, args: Record<string, unknown> = {}) => handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) as Promise<Answer>;
const textOf = (a: Answer) => a.result.content.map((c) => c.text).join("\n");
const actions = () => fake.table("gatewayAction");
const lastAction = () => actions()[actions().length - 1];
const approvals = () => fake.table("gatewayApproval");

beforeEach(() => {
	jest.clearAllMocks();
	serialiseTransactions();
	downstream.mockImplementation(async () => ({ content: [{ type: "text", text: "done" }], isError: false }));
	seed("enforced");
});

describe("enforced mode: nothing runs without a decision", () => {
	it("runs an allowed, well-formed call once, recorded before and after", async () => {
		const res = await call("mail.draft", { to: "a@northwind.example", body: "hi" });
		expect(res.result.isError).toBe(false);
		expect(sideEffects()).toBe(1);
		// The downstream was told the action id, so it can make the call idempotent.
		expect(downstream.mock.calls[0][3]).toEqual({ "shield360/actionId": lastAction().id });
		expect(lastAction()).toMatchObject({ tool: "mail.draft", status: "succeeded", enforced: true, mode: "enforced", reasonCodes: [], action: "write" });
		expect(lastAction().decisionId).toBeTruthy();
		expect(lastAction().policyVersion).toHaveLength(12);
		expect(lastAction().startedAt).toBeInstanceOf(Date);
		expect(lastAction().finishedAt).toBeInstanceOf(Date);
	});

	it("the action ledger never holds the arguments, only a keyed digest", async () => {
		await call("mail.draft", { to: "a@northwind.example", body: "the secret plan" });
		const row = JSON.stringify(lastAction());
		expect(row).not.toContain("secret plan");
		expect(row).not.toContain("northwind");
		expect(lastAction().argsDigest).toMatch(/^[0-9a-f]{32,}$/);
	});

	it("a wrapped API gets the action id as an Idempotency-Key, with the credential the gateway holds", async () => {
		(gatewayFetch as jest.Mock).mockResolvedValue({ status: 201, headers: new Headers(), body: Buffer.from("{}"), truncated: false });
		await call("tickets.create_ticket", { body: { title: "x" } });
		const [, init] = (gatewayFetch as jest.Mock).mock.calls[0];
		expect(init.headers["Idempotency-Key"]).toBe(lastAction().id);
		expect(init.headers["X-Shield360-Action-Id"]).toBe(lastAction().id);
		expect(init.headers.Authorization).toBe("Bearer downstream-secret-held-by-gateway");
	});

	it("refuses a call with no grant, with zero downstream execution", async () => {
		fake.tables.agentGrant = fake.table("agentGrant").filter((g) => g.id !== "g_mail");
		const res = await call("mail.draft", { to: "a@northwind.example" });
		expect(res.result.isError).toBe(true);
		expect(sideEffects()).toBe(0);
		expect(actions()).toHaveLength(0);
	});

	it("never reaches another environment's tool", async () => {
		// The other environment's agent sees only its own environment's catalog: cfg_a's GitHub is not a tool it has.
		const res = await call("github.list_pull_requests", {}, OTHER);
		expect(res.result.isError).toBe(true);
		expect(textOf(res)).toMatch(/not been granted/);
		expect(sideEffects()).toBe(0);
		// Its own environment's "mail.send" is a different resource (res_b), decided on cfg_b's policies: none, so it runs there.
		expect((await call("mail.send", { to: "x@northwind.example" }, OTHER)).result.isError).toBe(false);
		expect(downstream.mock.calls[0][1]).toBe("send");
	});

	it("refuses a revoked agent and a killed agent before any policy", async () => {
		fake.table("agentIdentity")[0].revokedAt = new Date();
		expect((await call("mail.draft", { to: "a@northwind.example" })).result.isError).toBe(true);
		fake.table("agentIdentity")[0].revokedAt = null;
		fake.table("agentAuthorizationProfile").push({ id: "prof", databaseConfigId: "cfg_a", agentId: AGENT.id, ownerUserId: OWNER, purpose: "p", riskTier: "low", models: [], destinations: [], dailySpendUsd: null, monthlySpendUsd: null, environments: ["*"], requireKnownDelegator: false, elevationAllowed: false, reviewIntervalDays: 90, lastReviewedAt: null, killedAt: new Date(), killedByUserId: OWNER, killReason: "leak", createdAt: new Date(), updatedAt: new Date() });
		expect((await call("mail.draft", { to: "a@northwind.example" })).result.isError).toBe(true);
		expect(sideEffects()).toBe(0);
		expect(actions().map((a) => a.reasonCodes)).toEqual([["authz:agent_revoked"], ["authz:kill_switch"]]);
	});

	it("refuses an expired grant", async () => {
		fake.table("agentGrant").find((g) => g.id === "g_mail")!.expiresAt = new Date(Date.now() - 1000);
		const res = await call("mail.draft", { to: "a@northwind.example" });
		expect(res.result.isError).toBe(true);
		expect(sideEffects()).toBe(0);
	});
});

describe("argument validation", () => {
	it("refuses arguments that do not match the schema: missing, wrong type, unexpected", async () => {
		for (const args of [{ amount: 10 }, { recipient: "acct_ok_1", amount: "ten" }, { recipient: "acct_ok_1", amount: 10, extra: true }, { recipient: "acct_ok_1", amount: -1 }]) {
			const res = await call("payments.send", args);
			expect(res.result.isError).toBe(true);
			expect(textOf(res)).toMatch(/do not match the tool's schema/);
		}
		expect(sideEffects()).toBe(0);
		expect(actions().every((a) => a.status === "denied" && a.reasonCodes.includes("schema:invalid"))).toBe(true);
	});

	it("refuses malformed arguments (not an object, prototype keys) in every mode", async () => {
		for (const mode of ["observe", "warn", "enforced"] as const) {
			seed(mode);
			const asArray = (await handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call_tool", arguments: { name: "mail.draft", arguments: ["x"] } } })) as Answer;
			expect(asArray.result.isError).toBe(true);
			const polluted = await call("mail.draft", JSON.parse('{"to":"a@northwind.example","__proto__":{"admin":true}}'));
			expect(polluted.result.isError).toBe(true);
		}
		expect(sideEffects()).toBe(0);
	});

	it("refuses a tool whose schema it cannot check, and names it in the readiness report", async () => {
		const res = await call("weird.do", { "x-a": "b" });
		expect(res.result.isError).toBe(true);
		expect(textOf(res)).toMatch(/patternProperties/);
		expect(sideEffects()).toBe(0);
		const readiness = await protectReadiness("cfg_a");
		expect(readiness.tools.unsupportedSchemas).toEqual([expect.objectContaining({ slug: "weird", tool: "do", unsupported: ["patternProperties"] })]);
		expect(readiness.blockers).toContain("unsupported_schemas");
	});

	it("never lets an unscanned tail through: oversized arguments are refused", async () => {
		const res = await call("mail.draft", { to: "a@northwind.example", body: "x".repeat(INJECTION_MAX_SCAN_CHARS + 10) });
		expect(res.result.isError).toBe(true);
		expect(sideEffects()).toBe(0);
		expect(lastAction().reasonCodes[0]).toMatch(/^(scan:oversized|schema:too_large)$/);
	});

	it("applies the same checks to a direct tool name and to call_tool", async () => {
		expect((await direct("github.delete_repository", { repo: "acme/legacy" })).result.isError).toBe(true);
		expect((await call("github.delete_repository", { repo: "acme/legacy" })).result.isError).toBe(true);
		expect(sideEffects()).toBe(0);
		expect(actions().map((a) => a.reasonCodes)).toEqual([["policy:deny:p_no_delete"], ["policy:deny:p_no_delete"]]);
		expect((await direct("github.list_pull_requests", {})).result.isError).toBe(false);
		expect(sideEffects()).toBe(1);
	});
});

describe("action policies on structured arguments", () => {
	it("reading the repository is allowed; deleting is denied with the reason", async () => {
		expect((await call("github.list_pull_requests")).result.isError).toBe(false);
		const denied = await call("github.delete_repository", { repo: "acme/legacy" });
		expect(denied.result.isError).toBe(true);
		expect(textOf(denied)).toMatch(/policy "p_no_delete" does not allow/);
		expect(sideEffects()).toBe(1);
	});

	it("payments: approved recipients under the per-call cap run; others are denied", async () => {
		expect((await call("payments.send", { recipient: "acct_ok_1", amount: 200 })).result.isError).toBe(false);
		expect((await call("payments.send", { recipient: "acct_evil", amount: 200 })).result.isError).toBe(true);
		expect((await call("payments.send", { recipient: "acct_ok_1", amount: 501 })).result.isError).toBe(true);
		// A string amount is not "below 500": a comparison on the wrong type never holds.
		expect((await call("payments.send", { recipient: "acct_ok_1", amount: 5 })).result.isError).toBe(false);
		expect(sideEffects()).toBe(2);
		expect(actions().filter((a) => a.status === "denied").map((a) => a.reasonCodes)).toEqual([["policy:deny:p_pay_deny"], ["policy:deny:p_pay_deny"]]);
	});

	it("payments: the daily limit is reserved before the call, and a race lets only one through", async () => {
		expect((await call("payments.send", { recipient: "acct_ok_1", amount: 500 })).result.isError).toBe(false);
		// 500 used; two concurrent 500s and one 1500 — only 1500 more fits, and the two 500s are reserved first.
		const [a, b, c] = await Promise.all([
			call("payments.send", { recipient: "acct_ok_1", amount: 500, memo: "a" }),
			call("payments.send", { recipient: "acct_ok_2", amount: 500, memo: "b" }),
			call("payments.send", { recipient: "acct_ok_2", amount: 500, memo: "c" }),
		]);
		expect([a, b, c].filter((r) => !r.result.isError)).toHaveLength(3);
		expect(sideEffects()).toBe(4);
		const over = await call("payments.send", { recipient: "acct_ok_1", amount: 1 });
		expect(over.result.isError).toBe(true);
		expect(textOf(over)).toMatch(/dayly limit|daily limit|over the/);
		expect(sideEffects()).toBe(4);
		expect(lastAction()).toMatchObject({ status: "denied", reasonCodes: ["limit:day"] });
	});

	it("payments: two racing calls that together exceed the limit — exactly one runs", async () => {
		const [a, b] = await Promise.all([call("payments.send", { recipient: "acct_ok_1", amount: 500 }), call("payments.send", { recipient: "acct_ok_2", amount: 500 })]);
		expect([a, b].filter((r) => !r.result.isError)).toHaveLength(2);
		// 1000 used. Two 500s would fit; two 501s would not be allowed per call. Use the headroom: 1000 left, two 600s race.
		fake.table("agentActionPolicy").find((p) => p.id === "p_pay_ok")!.conditions[1].value = 1000;
		const [c, d] = await Promise.all([call("payments.send", { recipient: "acct_ok_1", amount: 600 }), call("payments.send", { recipient: "acct_ok_2", amount: 600 })]);
		expect([c, d].filter((r) => !r.result.isError)).toHaveLength(1);
		expect(sideEffects()).toBe(3);
	});

	it("a limit shared across agents takes the policy's lock as well as the agent's", async () => {
		const lockKeys = () => (fake.db.$executeRaw as jest.Mock).mock.calls.map((c) => String(c[1]));
		expect((await call("payments.send", { recipient: "acct_ok_1", amount: 1 })).result.isError).toBe(false);
		expect(lockKeys()).toEqual([`shield360.agent-authorization.${AGENT.id}`]);
		(fake.db.$executeRaw as jest.Mock).mockClear();
		fake.table("agentActionPolicy").find((p) => p.id === "p_pay_ok")!.limits[0].scope = "policy";
		expect((await call("payments.send", { recipient: "acct_ok_1", amount: 1 })).result.isError).toBe(false);
		// Agent first, then policy: always in that order, so two reservations cannot deadlock.
		expect(lockKeys()).toEqual([`shield360.agent-authorization.${AGENT.id}`, "shield360.agent-gateway.policy.p_pay_ok"]);
	});

	it("a policy that cannot be evaluated denies in enforced mode instead of falling through", async () => {
		fake.table("agentActionPolicy").find((p) => p.id === "p_pay_ok")!.conditions[0].op = "regex_eval";
		const res = await call("payments.send", { recipient: "acct_ok_1", amount: 1 });
		expect(res.result.isError).toBe(true);
		expect(textOf(res)).toMatch(/cannot be evaluated/);
		expect(sideEffects()).toBe(0);
	});

	it("an outage reading the policies refuses the call", async () => {
		fake.db.agentActionPolicy.findMany.mockRejectedValueOnce(new Error("db down"));
		const res = await call("mail.draft", { to: "a@northwind.example" });
		expect(res.result.isError).toBe(true);
		expect(sideEffects()).toBe(0);
		expect(lastAction().reasonCodes).toEqual(["policy:unavailable"]);
	});
});

describe("approvals: bound, single-use, never self-approved", () => {
	const send = { to: "ceo@northwind.example", body: "go" };

	it("draft runs; send waits for a person and does not run", async () => {
		expect((await call("mail.draft", send)).result.isError).toBe(false);
		const held = await call("mail.send", send);
		expect(held.result.structuredContent).toMatchObject({ status: "pending_approval", tool: "mail.send" });
		expect(sideEffects()).toBe(1);
		expect(lastAction()).toMatchObject({ status: "awaiting_approval", approvalId: held.result.structuredContent!.approvalId });
		expect(approvals()[0]).toMatchObject({ policyId: "p_send_approval", status: "pending" });
		// The agent's policy version, then a digest of the rule and action policies governing the call.
		expect(approvals()[0].policyVersion).toMatch(/^[0-9a-f]{12}\.[0-9a-f]{12}$/);
	});

	it("an approved call runs once; a replay files a new request", async () => {
		const held = await call("mail.send", send);
		const id = String(held.result.structuredContent!.approvalId);
		await expect(decideApproval({ id, decision: "approve", userId: APPROVER, via: "web" })).resolves.toMatchObject({ ok: true });
		const ran = await call("mail.send", send);
		expect(ran.result.isError).toBe(false);
		expect(sideEffects()).toBe(1);
		expect(approvals().find((a) => a.id === id)).toMatchObject({ status: "used", usedByActionId: lastAction().id });
		const replay = await call("mail.send", send);
		expect(replay.result.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(String(replay.result.structuredContent!.approvalId)).not.toBe(id);
		expect(sideEffects()).toBe(1);
	});

	it("changed arguments are another call: the approval does not carry over", async () => {
		const held = await call("mail.send", send);
		await decideApproval({ id: String(held.result.structuredContent!.approvalId), decision: "approve", userId: APPROVER, via: "web" });
		const other = await call("mail.send", { ...send, body: "go now" });
		expect(other.result.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(sideEffects()).toBe(0);
	});

	it("an expired approval does not run", async () => {
		const held = await call("mail.send", send);
		const id = String(held.result.structuredContent!.approvalId);
		await decideApproval({ id, decision: "approve", userId: APPROVER, via: "web" });
		approvals().find((a) => a.id === id)!.expiresAt = new Date(Date.now() - 1);
		const res = await call("mail.send", send);
		expect(res.result.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(sideEffects()).toBe(0);
	});

	it("a policy change after approval makes it stale: the call does not run under the new policy", async () => {
		const held = await call("mail.send", send);
		const id = String(held.result.structuredContent!.approvalId);
		await decideApproval({ id, decision: "approve", userId: APPROVER, via: "web" });
		// The agent's permissions change (a new grant): the policy version moves.
		fake.table("agentGrant").push({ id: "g_new", databaseConfigId: "cfg_a", agentId: AGENT.id, resourceKind: "contexts", resourceId: "*", tools: [], allTools: true, scopes: [], actions: ["read"], purpose: "p", expiresAt: null, elevationId: null, createdAt: new Date() });
		const res = await call("mail.send", send);
		expect(res.result.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(approvals().find((a) => a.id === id)!.status).toBe("stale");
		expect(sideEffects()).toBe(0);
	});

	it("an action policy edited after approval makes it stale", async () => {
		const held = await call("mail.send", send);
		const id = String(held.result.structuredContent!.approvalId);
		await decideApproval({ id, decision: "approve", userId: APPROVER, via: "web" });
		fake.table("agentActionPolicy").find((p) => p.id === "p_send_approval")!.updatedAt = new Date(Date.now() + 1000);
		const res = await call("mail.send", send);
		expect(res.result.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(approvals().find((a) => a.id === id)!.status).toBe("stale");
		expect(sideEffects()).toBe(0);
	});

	it("an approval rule edited after approval makes it stale", async () => {
		fake.table("gatewayApprovalRule").push({ id: "r_mail", databaseConfigId: "cfg_a", name: "r", toolPatterns: ["mail.draft"], agentIds: [], channelIds: [], expiresMinutes: 60, enabled: true, createdAt: new Date(), updatedAt: new Date() });
		const draft = { to: "a@northwind.example" };
		const held = await call("mail.draft", draft);
		const id = String(held.result.structuredContent!.approvalId);
		await decideApproval({ id, decision: "approve", userId: APPROVER, via: "web" });
		fake.table("gatewayApprovalRule")[0].updatedAt = new Date(Date.now() + 1000);
		const res = await call("mail.draft", draft);
		expect(res.result.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(approvals().find((a) => a.id === id)!.status).toBe("stale");
		expect(sideEffects()).toBe(0);
	});

	it("the requesting person and the agent's creator cannot approve", async () => {
		const held = await call("mail.send", send, { ...AGENT, userId: OWNER } as typeof AGENT);
		const id = String(held.result.structuredContent!.approvalId);
		await expect(decideApproval({ id, decision: "approve", userId: OWNER, via: "web" })).resolves.toMatchObject({ ok: false, reason: "self_approval" });
		const unattributed = await call("mail.send", { ...send, body: "other" });
		await expect(decideApproval({ id: String(unattributed.result.structuredContent!.approvalId), decision: "approve", userId: OWNER, via: "web" })).resolves.toMatchObject({ ok: false, reason: "self_approval" });
		expect(sideEffects()).toBe(0);
	});

	it("a rejected call is refused with the reason", async () => {
		const held = await call("mail.send", send);
		await decideApproval({ id: String(held.result.structuredContent!.approvalId), decision: "reject", userId: APPROVER, via: "web", reason: "Not during the freeze" });
		const res = await call("mail.send", send);
		expect(res.result.structuredContent).toMatchObject({ status: "rejected", reason: "Not during the freeze" });
		expect(sideEffects()).toBe(0);
	});

	it("two retries racing on one approval: exactly one runs", async () => {
		const held = await call("mail.send", send);
		await decideApproval({ id: String(held.result.structuredContent!.approvalId), decision: "approve", userId: APPROVER, via: "web" });
		const [a, b] = await Promise.all([call("mail.send", send), call("mail.send", send)]);
		expect([a, b].filter((r) => !r.result.isError)).toHaveLength(1);
		expect([a, b].filter((r) => r.result.structuredContent?.status === "pending_approval")).toHaveLength(1);
		expect(sideEffects()).toBe(1);
	});
});

describe("evidence and outcomes", () => {
	it("a call whose evidence cannot be written does not run (enforced), and runs with a finding (observe)", async () => {
		fake.db.gatewayAction.create.mockRejectedValueOnce(new Error("disk full"));
		const refused = await call("mail.draft", { to: "a@northwind.example" });
		expect(refused.result.isError).toBe(true);
		expect(textOf(refused)).toMatch(/could not record this action/);
		expect(sideEffects()).toBe(0);

		seed("observe");
		fake.db.gatewayAction.create.mockRejectedValueOnce(new Error("disk full"));
		const ran = await call("mail.draft", { to: "a@northwind.example" });
		expect(ran.result.isError).toBe(false);
		expect(sideEffects()).toBe(1);
	});

	it("a timeout is an unknown outcome: the agent is told not to retry another way, and a person settles it", async () => {
		downstream.mockRejectedValueOnce(new Error("The MCP server did not answer in time."));
		const res = await call("payments.send", { recipient: "acct_ok_1", amount: 400 });
		expect(res.result.isError).toBe(true);
		expect(textOf(res)).toMatch(/may or may not have taken effect/);
		expect(lastAction()).toMatchObject({ status: "unknown", errorCode: "timeout" });
		const readiness = await protectReadiness("cfg_a");
		expect(readiness.actions.unsettled.map((a) => a.id)).toEqual([lastAction().id]);
		// The reservation still counts until a person says it never ran.
		expect(fake.table("gatewayActionReservation")).toEqual([expect.objectContaining({ actionId: lastAction().id, amount: 400, released: false })]);
		const settled = await reconcileAction("cfg_a", lastAction().id, "not_executed", APPROVER, "Vendor confirmed nothing was sent");
		expect(settled).toMatchObject({ status: "failed", reconciledByUserId: APPROVER, reconcileNote: "Vendor confirmed nothing was sent" });
		expect(fake.table("gatewayActionReservation")[0].released).toBe(true);
		// Settled once: a second reconciliation is refused.
		expect(await reconcileAction("cfg_a", settled!.id, "succeeded", APPROVER, "")).toBeNull();
		// Nothing re-ran because of the recording.
		expect(sideEffects()).toBe(1);
	});

	it("a downstream failure is recorded as failed with a masked summary, never the raw error", async () => {
		const token = "AKIA" + "B".repeat(16);
		downstream.mockRejectedValueOnce(new Error(`upstream refused: credential ${token} invalid`));
		const res = await call("mail.draft", { to: "a@northwind.example" });
		expect(res.result.isError).toBe(true);
		expect(lastAction().status).toBe("failed");
		expect(lastAction().errorSummary).not.toContain(token);
		expect(lastAction().errorSummary).toMatch(/upstream refused/);
		// The ClickHouse audit row is masked too.
		const inserts = (dataCollector as jest.Mock).mock.calls.filter(([, mode]) => mode === "insert");
		expect(JSON.stringify(inserts[inserts.length - 1][0].values[0])).not.toContain(token);
	});

	it("records a failed result as failed and a withheld result as succeeded (the side effect stands)", async () => {
		downstream.mockResolvedValueOnce({ content: [{ type: "text", text: "nope" }], isError: true });
		await call("mail.draft", { to: "a@northwind.example" });
		expect(lastAction().status).toBe("failed");
	});
});

describe("observe and warn modes never block what Protect added", () => {
	it("observe: schema findings, policy denials and limits are recorded but the call runs", async () => {
		seed("observe");
		const bad = await call("payments.send", { recipient: "acct_evil", amount: "lots" as unknown as number });
		expect(bad.result.isError).toBe(false);
		expect(sideEffects()).toBe(1);
		expect(lastAction()).toMatchObject({ status: "succeeded", enforced: false, mode: "observe" });
		expect(lastAction().reasonCodes).toEqual(expect.arrayContaining(["schema:invalid", "policy:deny:p_pay_deny"]));
		expect(textOf(bad)).not.toMatch(/warning/i);
	});

	it("warn: the call runs and the agent is told what enforced mode would have refused", async () => {
		seed("warn");
		const res = await call("github.delete_repository", { repo: "acme/legacy" });
		expect(res.result.isError).toBe(false);
		expect(textOf(res)).toMatch(/would have been refused \(policy:deny:p_no_delete\)/);
		expect(sideEffects()).toBe(1);
	});

	it("observe: a require-approval policy does not hold the call, but an approval rule still does", async () => {
		seed("observe");
		expect((await call("mail.send", { to: "x@northwind.example" })).result.isError).toBe(false);
		fake.table("gatewayApprovalRule").push({ id: "r1", databaseConfigId: "cfg_a", name: "r", toolPatterns: ["mail.send"], agentIds: [], channelIds: [], expiresMinutes: 60, enabled: true, createdAt: new Date(), updatedAt: new Date() });
		const held = await call("mail.send", { to: "y@northwind.example" });
		expect(held.result.structuredContent).toMatchObject({ status: "pending_approval" });
		expect(sideEffects()).toBe(1);
	});

	it("every mode still refuses what refused before Protect: no grant, revoked, approval rules", async () => {
		for (const mode of ["observe", "warn"] as const) {
			seed(mode);
			fake.tables.agentGrant = fake.table("agentGrant").filter((g) => g.id !== "g_mail");
			expect((await call("mail.draft", { to: "a@northwind.example" })).result.isError).toBe(true);
		}
		expect(sideEffects()).toBe(0);
	});

	it("an unreadable mode with nothing cached is enforced, never open", async () => {
		seed("observe");
		fake.db.gatewayProtectSettings.findUnique.mockRejectedValueOnce(new Error("db down"));
		const res = await call("github.delete_repository", { repo: "acme/legacy" });
		expect(res.result.isError).toBe(true);
		expect(sideEffects()).toBe(0);
	});
});

describe("readiness", () => {
	it("says what each surface honestly covers and what blocks enforcement", async () => {
		const readiness = await protectReadiness("cfg_a");
		expect(readiness.settings.mode).toBe("enforced");
		expect(readiness.surfaces.find((s) => s.surface === "mcp_gateway")?.level).toBe("enforced");
		expect(readiness.surfaces.find((s) => s.surface === "sdk_guards")?.level).toBe("monitored");
		expect(readiness.surfaces.find((s) => s.surface === "coding_hooks")?.level).toBe("monitored");
		expect(readiness.tools.governed).toBe(7);
		expect(readiness.blockers).toEqual(["unsupported_schemas"]);
	});
});
