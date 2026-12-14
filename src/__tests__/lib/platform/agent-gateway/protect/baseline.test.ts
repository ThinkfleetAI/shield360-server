/**
 * @jest-environment node
 *
 * SHIELD: Shield Protect — call-count limits, call-fact conditions ($action,
 * $words) and the high-risk actions baseline, end to end through the gateway
 * on the in-memory store. The claims under test: a count limit cannot be
 * overshot by concurrent calls and rolls over with its window; a count limit
 * this version cannot read denies in enforced mode; the baseline holds
 * high-risk classes of tools for approval, caps writes, applies idempotently
 * and never touches an administrator's own policies.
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
	apiTargetFor: jest.fn(),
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
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { decideApproval } from "@/lib/platform/agent-gateway/approvals/requests";
import { resetProtectSettings, type ProtectMode } from "@/lib/platform/agent-gateway/protect/mode";
import { LimitExceeded, reserveAndOpen, type ActionBase } from "@/lib/platform/agent-gateway/protect/ledger";
import { conditionHolds, evaluatePolicies, limitProblem, parseActionPolicy, type ActionPolicy } from "@/lib/platform/agent-gateway/protect/policies";
import { BASELINE_KEYS, applyBaseline, baselinePolicies, baselinePolicyId } from "@/lib/platform/agent-gateway/protect/baseline";
import { protectReadiness } from "@/lib/platform/agent-gateway/protect/readiness";

process.env.NEXTAUTH_SECRET = "test-secret-for-protect-baseline";

const AGENT = { id: "ag_ops", name: "ops-agent", tenantId: "cfg_a" };
const OWNER = "user_owner";
const APPROVER = "user_approver";

const downstream = callRemoteTool as jest.Mock;
const sideEffects = () => downstream.mock.calls.length;
const actions = () => fake.table("gatewayAction");
const lastAction = () => actions()[actions().length - 1];
const policies = () => fake.table("agentActionPolicy");

const tool = (name: string, extra: Record<string, unknown> = {}) => ({ name, description: name, inputSchema: { type: "object", properties: { id: { type: "string" }, n: { type: "number" } } }, ...extra });

function seed(mode: ProtectMode = "enforced") {
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" }, { id: "proj_b", organisationId: "org_b" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	t("user").push({ id: OWNER, email: "owner@northwind.example" }, { id: APPROVER, email: "approver@northwind.example" });
	t("organisationUser").push({ organisationId: "org_a", userId: OWNER, role: "member", roleId: null }, { organisationId: "org_a", userId: APPROVER, role: "member", roleId: null });
	t("agentIdentity").push({ id: AGENT.id, name: AGENT.name, databaseConfigId: "cfg_a", tokenHash: "h1", revokedAt: null, lastUsedAt: new Date(), createdByUserId: OWNER });
	t("toolResource").push({
		id: "res_ops",
		databaseConfigId: "cfg_a",
		slug: "ops",
		name: "Ops",
		enabled: true,
		toolCatalog: [
			tool("list_transfers"),
			tool("get_record", { annotations: { readOnlyHint: true } }),
			tool("delete_record"),
			tool("purge", { annotations: { destructiveHint: true } }),
			tool("sendPayment"),
			tool("transfer_funds"),
			tool("add_collaborator"),
			tool("assign_role"),
			tool("export_users"),
			tool("send_email"),
			tool("publish_post"),
			tool("update_ticket"),
			tool("create_note"),
		],
	});
	t("agentGrant").push({ id: "g_ops", databaseConfigId: "cfg_a", agentId: AGENT.id, resourceKind: "tool_resource", resourceId: "res_ops", tools: [], allTools: true, scopes: [], actions: ["read", "write", "delete"], purpose: "test", expiresAt: null, elevationId: null, createdAt: new Date(Date.now() - 86_400_000) });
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

/** Prisma's skipDuplicates on the primary key, which the in-memory store does not model. */
function primaryKeyOnCreateMany() {
	fake.db.agentActionPolicy.createMany = jest.fn(async (args: { data: Record<string, unknown>[]; skipDuplicates?: boolean }) => {
		let count = 0;
		for (const data of args.data) {
			if (policies().some((p) => p.id === data.id)) {
				if (args.skipDuplicates) continue;
				throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
			}
			policies().push({ createdAt: new Date(), updatedAt: new Date(), ...data });
			count++;
		}
		return { count };
	});
}

type Answer = { result: { content: { text: string }[]; isError: boolean; structuredContent?: Record<string, unknown> } };
const call = (name: string, args: Record<string, unknown> = {}) =>
	handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call_tool", arguments: { name, arguments: args } } }) as Promise<Answer>;
const textOf = (a: Answer) => a.result.content.map((c) => c.text).join("\n");
const held = (a: Answer) => a.result.structuredContent?.status === "pending_approval";

function policy(id: string, priority: number, p: Partial<ActionPolicy> & Record<string, unknown>) {
	return { id, databaseConfigId: "cfg_a", name: id, description: "", enabled: true, priority, toolPatterns: ["*"], agentIds: [], effect: "allow", conditions: [], limits: [], approvalChannelIds: [], approvalExpiresMinutes: 60, createdByUserId: OWNER, createdAt: new Date(Date.now() - 1000 * priority), updatedAt: new Date(), ...p };
}

beforeEach(() => {
	jest.clearAllMocks();
	serialiseTransactions();
	primaryKeyOnCreateMany();
	downstream.mockImplementation(async () => ({ content: [{ type: "text", text: "done" }], isError: false }));
	seed("enforced");
});

describe("count limits: validation", () => {
	const body = (limits: unknown[], effect = "allow") => ({ name: "n", toolPatterns: ["ops.*"], effect, limits });

	it("accepts a count limit with no path, and keeps sum limits as they were", () => {
		const [err, input] = parseActionPolicy(body([{ kind: "count", window: "hour", max: 50 }, { path: "n", window: "day", max: 10, scope: "policy" }]));
		expect(err).toBeNull();
		expect(input!.limits).toEqual([
			{ kind: "count", window: "hour", max: 50, scope: "agent" },
			{ path: "n", window: "day", max: 10, scope: "policy" },
		]);
	});

	it("refuses a count limit with a path, a fractional max, or an unknown kind", () => {
		expect(parseActionPolicy(body([{ kind: "count", path: "n", window: "hour", max: 5 }]))[0]).toMatch(/limit is not valid: path/);
		expect(parseActionPolicy(body([{ kind: "count", window: "hour", max: 2.5 }]))[0]).toMatch(/limit is not valid: max/);
		expect(parseActionPolicy(body([{ kind: "counter", window: "hour", max: 5 }]))[0]).toMatch(/limit is not valid: kind counter/);
		expect(parseActionPolicy(body([{ kind: "count", window: "week", max: 5 }]))[0]).toMatch(/limit is not valid: window/);
	});

	it("allows limits on require_approval policies but not on deny", () => {
		expect(parseActionPolicy(body([{ kind: "count", window: "hour", max: 5 }], "require_approval"))[0]).toBeNull();
		expect(parseActionPolicy(body([{ kind: "count", window: "hour", max: 5 }], "deny"))[0]).toMatch(/denied call never runs/);
	});

	it("a stored limit an older shape cannot read is a problem, so the policy is invalid", () => {
		expect(limitProblem({ kind: "count", window: "hour", max: 5, scope: "agent" })).toBeNull();
		expect(limitProblem({ path: "n", window: "hour", max: 5 })).toBeNull();
		expect(limitProblem({ kind: "rate", window: "hour", max: 5 })).toMatch(/^kind/);
	});
});

describe("count limits: enforcement", () => {
	it("concurrent calls cannot overshoot: exactly max run, the rest are refused with nothing downstream", async () => {
		policies().push(policy("p_cap", 10, { toolPatterns: ["ops.create_note"], limits: [{ kind: "count", window: "hour", max: 3, scope: "agent" }] }));
		const answers = await Promise.all(Array.from({ length: 6 }, (_, i) => call("ops.create_note", { id: `n${i}` })));
		expect(answers.filter((a) => !a.result.isError)).toHaveLength(3);
		expect(sideEffects()).toBe(3);
		const refused = answers.filter((a) => a.result.isError);
		expect(refused).toHaveLength(3);
		expect(textOf(refused[0])).toMatch(/limit of 3 calls an hour/);
		expect(actions().filter((a) => a.status === "denied").map((a) => a.reasonCodes)).toEqual([["limit:calls:hour"], ["limit:calls:hour"], ["limit:calls:hour"]]);
		expect(fake.table("gatewayActionReservation").map((r) => r.amount)).toEqual([1, 1, 1]);
	});

	it("observe mode counts but never refuses", async () => {
		seed("observe");
		policies().push(policy("p_cap", 10, { toolPatterns: ["ops.create_note"], limits: [{ kind: "count", window: "hour", max: 1, scope: "agent" }] }));
		expect((await call("ops.create_note", { id: "a" })).result.isError).toBe(false);
		expect((await call("ops.create_note", { id: "b" })).result.isError).toBe(false);
		expect(sideEffects()).toBe(2);
		expect(lastAction()).toMatchObject({ status: "succeeded", enforced: false, reasonCodes: ["limit:calls:hour"] });
	});

	it("a count limit this version cannot read denies in enforced mode instead of being skipped", async () => {
		policies().push(policy("p_bad", 10, { toolPatterns: ["ops.create_note"], limits: [{ kind: "per_second", window: "hour", max: 100, scope: "agent" } as never] }));
		const res = await call("ops.create_note", { id: "a" });
		expect(res.result.isError).toBe(true);
		expect(textOf(res)).toMatch(/cannot be evaluated/);
		expect(sideEffects()).toBe(0);
		expect(lastAction().reasonCodes).toEqual(["policy:invalid:p_bad"]);
	});

	it("a policy-wide count limit is shared by every agent, under the policy's lock", async () => {
		policies().push(policy("p_shared", 10, { toolPatterns: ["ops.create_note"], limits: [{ kind: "count", window: "day", max: 1, scope: "policy" }] }));
		fake.table("agentIdentity").push({ id: "ag_two", name: "two", databaseConfigId: "cfg_a", tokenHash: "h3", revokedAt: null, lastUsedAt: new Date(), createdByUserId: OWNER });
		fake.table("agentGrant").push({ ...fake.table("agentGrant")[0], id: "g_two", agentId: "ag_two" });
		expect((await call("ops.create_note", { id: "a" })).result.isError).toBe(false);
		const second = (await handleGatewayMessage({ id: "ag_two", name: "two", tenantId: "cfg_a" }, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call_tool", arguments: { name: "ops.create_note", arguments: { id: "b" } } } })) as Answer;
		expect(second.result.isError).toBe(true);
		expect((fake.db.$executeRaw as jest.Mock).mock.calls.map((c) => String(c[1]))).toContain("shield360.agent-gateway.policy.p_shared");
	});

	it("rolls over with its window: the next hour starts from zero", async () => {
		const limited = policy("p_roll", 10, { limits: [{ kind: "count", window: "hour", max: 2, scope: "agent" }] }) as unknown as ActionPolicy;
		const base: ActionBase = { tenantId: "cfg_a", agentId: AGENT.id, agentName: AGENT.name, sessionId: "s", tool: "ops.create_note", resourceKind: "tool_resource", resourceId: "res_ops", action: "write", argsDigest: "d", argsBytes: 2, mode: "enforced", policyVersion: "v", decisionId: "dec", policyId: "p_roll" };
		const reserve = (at: string) => reserveAndOpen({ base, observed: [], canonical: {}, policy: limited, approval: null, limitsObserveOnly: false }, new Date(at));
		await reserve("2026-10-28T10:05:00Z");
		await reserve("2026-10-28T10:59:59Z");
		await expect(reserve("2026-10-28T10:59:59.500Z")).rejects.toBeInstanceOf(LimitExceeded);
		await expect(reserve("2026-10-28T11:00:00Z")).resolves.toMatchObject({ limitFindings: [] });
		await reserve("2026-10-28T11:30:00Z");
		await expect(reserve("2026-10-28T11:45:00Z")).rejects.toBeInstanceOf(LimitExceeded);
		expect(fake.table("gatewayActionReservation")).toHaveLength(4);
	});

	it("a require-approval policy's count limit is reserved when the approved call runs", async () => {
		policies().push(policy("p_ask", 10, { toolPatterns: ["ops.update_ticket"], effect: "require_approval", limits: [{ kind: "count", window: "hour", max: 1, scope: "agent" }] }));
		const approveAndRun = async (id: string) => {
			const first = await call("ops.update_ticket", { id });
			expect(held(first)).toBe(true);
			await decideApproval({ id: String(first.result.structuredContent!.approvalId), decision: "approve", userId: APPROVER, via: "web" });
			return call("ops.update_ticket", { id });
		};
		expect((await approveAndRun("t1")).result.isError).toBe(false);
		const over = await approveAndRun("t2");
		expect(over.result.isError).toBe(true);
		expect(textOf(over)).toMatch(/limit of 1 calls an hour/);
		expect(sideEffects()).toBe(1);
	});
});

describe("call facts in conditions", () => {
	const facts = { action: "write", words: ["send", "payment"] };

	it("$action and $words are read from the call, never from the arguments", () => {
		expect(conditionHolds({ path: "$action", op: "eq", value: "write" }, { action: "delete" }, facts)).toBe(true);
		expect(conditionHolds({ path: "$words", op: "any_in", value: ["pay", "payment"] }, {}, facts)).toBe(true);
		expect(conditionHolds({ path: "$words", op: "any_in", value: ["refund"] }, { $words: ["refund"] }, facts)).toBe(false);
		// any_in on a scalar is in.
		expect(conditionHolds({ path: "$action", op: "any_in", value: ["write", "delete"] }, {}, facts)).toBe(true);
	});

	it("only the known facts may be named; any_in needs a list", () => {
		expect(parseActionPolicy({ name: "n", toolPatterns: ["*"], effect: "deny", conditions: [{ path: "$action", op: "eq", value: "delete" }] })[0]).toBeNull();
		expect(parseActionPolicy({ name: "n", toolPatterns: ["*"], effect: "deny", conditions: [{ path: "$agent", op: "eq", value: "x" }] })[0]).toMatch(/condition is not valid: path/);
		expect(parseActionPolicy({ name: "n", toolPatterns: ["*"], effect: "deny", conditions: [{ path: "$words", op: "any_in", value: "pay" }] })[0]).toMatch(/value list/);
	});

	it("a policy is decided on the facts the gateway passes", () => {
		const p = policy("p", 1, { effect: "deny", conditions: [{ path: "$action", op: "eq", value: "delete" }] }) as unknown as ActionPolicy;
		expect(evaluatePolicies([p], AGENT.id, "ops.x", {}, { action: "delete", words: [] }).kind).toBe("deny");
		expect(evaluatePolicies([p], AGENT.id, "ops.x", {}, { action: "write", words: [] }).kind).toBe("none");
	});
});

describe("the high-risk actions baseline", () => {
	it("every policy in the pack passes the same validation as one an administrator writes", () => {
		expect(baselinePolicies().map((p) => p.key)).toEqual([...BASELINE_KEYS]);
	});

	it("holds deletes, money movement, permission changes, bulk export and outbound sends; reads run; other writes run", async () => {
		await applyBaseline("cfg_a", OWNER);
		const expectHeld = ["ops.delete_record", "ops.purge", "ops.sendPayment", "ops.transfer_funds", "ops.add_collaborator", "ops.assign_role", "ops.export_users", "ops.send_email", "ops.publish_post"];
		for (const name of expectHeld) expect([name, held(await call(name, { id: "x" }))]).toEqual([name, true]);
		expect(sideEffects()).toBe(0);
		for (const name of ["ops.list_transfers", "ops.get_record", "ops.update_ticket", "ops.create_note"]) expect([name, (await call(name, { id: "x" })).result.isError]).toEqual([name, false]);
		expect(sideEffects()).toBe(4);
		const destructive = baselinePolicyId("cfg_a", "destructive");
		expect(fake.table("gatewayApproval").find((a) => a.tool === "ops.delete_record")).toMatchObject({ policyId: destructive });
	});

	it("caps writes per agent per hour", async () => {
		await applyBaseline("cfg_a", OWNER);
		policies().find((p) => p.id === baselinePolicyId("cfg_a", "writes"))!.limits[0].max = 2;
		const answers = await Promise.all([1, 2, 3, 4].map((i) => call("ops.create_note", { id: `n${i}` })));
		expect(answers.filter((a) => !a.result.isError)).toHaveLength(2);
		expect(sideEffects()).toBe(2);
	});

	it("in observe mode it records what it would hold, and every call runs", async () => {
		seed("observe");
		await applyBaseline("cfg_a", OWNER);
		expect((await call("ops.delete_record", { id: "x" })).result.isError).toBe(false);
		expect(sideEffects()).toBe(1);
		expect(lastAction()).toMatchObject({ status: "succeeded", enforced: false, reasonCodes: [`policy:require_approval:${baselinePolicyId("cfg_a", "destructive")}`] });
	});

	it("an administrator's own policies decide first", async () => {
		policies().push(policy("p_admin", 100, { toolPatterns: ["ops.delete_record"], effect: "deny" }));
		await applyBaseline("cfg_a", OWNER);
		const res = await call("ops.delete_record", { id: "x" });
		expect(res.result.isError).toBe(true);
		expect(lastAction().reasonCodes).toEqual(["policy:deny:p_admin"]);
	});

	it("applies idempotently, restores only what is missing, and never changes an edited or another policy", async () => {
		policies().push(policy("p_admin", 100, { toolPatterns: ["ops.purge"], effect: "deny" }));
		const first = await applyBaseline("cfg_a", OWNER);
		expect(first.created).toHaveLength(BASELINE_KEYS.length);
		expect((await applyBaseline("cfg_a", OWNER)).created).toHaveLength(0);
		expect(policies()).toHaveLength(BASELINE_KEYS.length + 1);
		// Edited and disabled by the administrator: left alone.
		const writes = policies().find((p) => p.id === baselinePolicyId("cfg_a", "writes"))!;
		writes.limits[0].max = 7;
		writes.enabled = false;
		// Deleted by the administrator: comes back.
		fake.tables.agentActionPolicy = policies().filter((p) => p.id !== baselinePolicyId("cfg_a", "money"));
		const again = await applyBaseline("cfg_a", OWNER);
		expect(again.created.map((p) => p.id)).toEqual([baselinePolicyId("cfg_a", "money")]);
		expect(again.skipped).toBe(BASELINE_KEYS.length - 1);
		expect(policies().find((p) => p.id === baselinePolicyId("cfg_a", "writes"))).toMatchObject({ enabled: false, limits: [expect.objectContaining({ max: 7 })] });
		expect(policies().find((p) => p.id === "p_admin")).toMatchObject({ effect: "deny", toolPatterns: ["ops.purge"] });
	});

	it("two applies at once do not duplicate", async () => {
		await Promise.all([applyBaseline("cfg_a", OWNER), applyBaseline("cfg_a", OWNER)]);
		expect(policies()).toHaveLength(BASELINE_KEYS.length);
	});

	it("belongs to one environment: another environment's ids differ and its policies are untouched", async () => {
		policies().push({ ...policy("p_b", 100, { effect: "deny" }), databaseConfigId: "cfg_b" });
		await applyBaseline("cfg_a", OWNER);
		expect(policies().filter((p) => p.databaseConfigId === "cfg_b")).toHaveLength(1);
		expect(baselinePolicyId("cfg_a", "writes")).not.toBe(baselinePolicyId("cfg_b", "writes"));
		expect(baselinePolicyId("cfg_a", "writes")).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
		await applyBaseline("cfg_b", OWNER);
		expect(policies().filter((p) => p.databaseConfigId === "cfg_b")).toHaveLength(BASELINE_KEYS.length + 1);
	});

	it("refuses rather than exceed the environment's policy cap", async () => {
		for (let i = 0; i < 197; i++) policies().push(policy(`p_${i}`, 100, { toolPatterns: [`x.t${i}`] }));
		await expect(applyBaseline("cfg_a", OWNER)).rejects.toMatchObject({ status: 409 });
		expect(policies()).toHaveLength(197);
	});

	it("readiness recommends it until a policy holds, refuses or caps something, and reports how much is in place", async () => {
		let readiness = await protectReadiness("cfg_a");
		expect(readiness.recommendations).toEqual(["no_high_risk_policy"]);
		expect(readiness.baseline).toEqual({ total: BASELINE_KEYS.length, applied: 0, policyIds: [] });
		expect(readiness.blockers).toEqual([]);
		await applyBaseline("cfg_a", OWNER);
		readiness = await protectReadiness("cfg_a");
		expect(readiness.recommendations).toEqual([]);
		expect(readiness.baseline.applied).toBe(BASELINE_KEYS.length);
		expect(readiness.policies.invalid).toBe(0);
	});
});
