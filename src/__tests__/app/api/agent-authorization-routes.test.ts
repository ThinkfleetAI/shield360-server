/**
 * @jest-environment node
 *
 * SHIELD: agent authorization's API. Reading and simulating need
 * agent_authorization.read; the policy, grants and kill switch need
 * agent_authorization.manage (administrators only); reviews are the owner's
 * or a reviewer's; elevation decisions need agent_authorization.approve and
 * never the requester's. The environment is always the caller's own (never
 * from the body): another environment's agent is not found. Malformed JSON
 * is a 400, and changes are audited without free text.
 */
import { createFakeDb } from "../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (h: unknown) => h }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async () => "org_a"),
}));
jest.mock("@/lib/platform/vault/external/request", () => ({ storeRequestTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/governance/approved-models-policy", () => ({ getApprovedModelsPolicy: jest.fn(async () => ({ enabled: false, providers: [], models: [] })) }));

import * as Overview from "@/app/api/agent-authorization/route";
import * as Agent from "@/app/api/agent-authorization/agents/[id]/route";
import * as Grants from "@/app/api/agent-authorization/agents/[id]/grants/route";
import * as Kill from "@/app/api/agent-authorization/agents/[id]/kill/route";
import * as Reviews from "@/app/api/agent-authorization/agents/[id]/reviews/route";
import * as Simulate from "@/app/api/agent-authorization/agents/[id]/simulate/route";
import * as Elevations from "@/app/api/agent-authorization/elevations/route";
import * as Elevation from "@/app/api/agent-authorization/elevations/[id]/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const any = (route: unknown) => route as any;
const OWNER = "user_owner";

function as(permissions: string[] | null, userId = "user_a") {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
}
const send = (method: string, path: string, body?: string) => new Request(`http://localhost${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body }) });
const ctx = (id: string) => ({ params: { id } });

const PROFILE = { ownerUserId: OWNER, purpose: "Drafts release notes from merged pull requests.", models: ["gpt-4o-mini"], environments: ["production"], dailySpendUsd: 2 };

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" });
	t("user").push({ id: OWNER, email: "owner@northwind.example", name: "Owner" }, { id: "user_aud", email: "aud@x.example", name: "Aud" });
	t("organisationUser").push({ organisationId: "org_a", userId: OWNER, role: "member", roleId: null, user: { id: OWNER } }, { organisationId: "org_a", userId: "user_aud", role: "auditor", roleId: null });
	t("agentIdentity").push(
		{ id: "ag_a", name: "release-notes-writer", description: "", databaseConfigId: "cfg_a", revokedAt: null, lastUsedAt: null },
		{ id: "ag_b", name: "other", description: "", databaseConfigId: "cfg_b", revokedAt: null, lastUsedAt: null }
	);
	t("toolResource").push({ id: "res_a", databaseConfigId: "cfg_a", slug: "github", name: "GitHub", enabled: true, toolCatalog: [{ name: "create_issue" }] }, { id: "res_b", databaseConfigId: "cfg_b", slug: "jira", name: "Jira", enabled: true, toolCatalog: [] });
});

describe("permissions", () => {
	it("lets a reader read and simulate, and refuses them every change", async () => {
		as(["agent_authorization.read"]);
		expect((await any(Overview.GET)(send("GET", "/api/agent-authorization"))).status).toBe(200);
		expect((await any(Simulate.POST)(send("POST", "/api/agent-authorization/agents/ag_a/simulate", JSON.stringify({ kind: "model", target: "gpt-4o" })), ctx("ag_a"))).status).toBe(200);
		expect((await any(Agent.PUT)(send("PUT", "/api/agent-authorization/agents/ag_a", JSON.stringify(PROFILE)), ctx("ag_a"))).status).toBe(403);
		expect((await any(Grants.POST)(send("POST", "/api/agent-authorization/agents/ag_a/grants", "{}"), ctx("ag_a"))).status).toBe(403);
		expect((await any(Kill.POST)(send("POST", "/api/agent-authorization/agents/ag_a/kill", JSON.stringify({ reason: "leak" })), ctx("ag_a"))).status).toBe(403);
		expect(fake.table("agentAuthorizationProfile")).toEqual([]);
	});

	it("gives management to administrators only; compliance officers review and approve; members only act through agents", () => {
		for (const key of ["agent_authorization.read", "agent_authorization.manage", "agent_authorization.review", "agent_authorization.approve"]) expect(role("admin")).toContain(key);
		expect(role("compliance")).toEqual(expect.arrayContaining(["agent_authorization.read", "agent_authorization.review", "agent_authorization.approve"]));
		for (const key of ["compliance", "analyst", "member", "viewer", "auditor"]) expect(role(key)).not.toContain("agent_authorization.manage");
		expect(role("member")).not.toContain("agent_authorization.read");
		expect(role("auditor")).not.toContain("agent_authorization.read");
	});

	it("refuses anyone not signed in", async () => {
		as(null);
		expect((await any(Overview.GET)(send("GET", "/api/agent-authorization"))).status).toBe(401);
	});
});

describe("the policy", () => {
	it("enrols an agent with an owner and purpose, audits counts not text, and refuses malformed JSON", async () => {
		as(role("admin"));
		expect((await any(Agent.PUT)(send("PUT", "/api/agent-authorization/agents/ag_a", "{bad"), ctx("ag_a"))).status).toBe(400);
		expect((await any(Agent.PUT)(send("PUT", "/api/agent-authorization/agents/ag_a", JSON.stringify({ ...PROFILE, purpose: "short" })), ctx("ag_a"))).status).toBe(400);
		expect((await any(Agent.PUT)(send("PUT", "/api/agent-authorization/agents/ag_a", JSON.stringify({ ...PROFILE, ownerUserId: "user_aud" })), ctx("ag_a"))).status).toBe(400);
		expect((await any(Agent.PUT)(send("PUT", "/api/agent-authorization/agents/ag_a", JSON.stringify({ ...PROFILE, destinations: ["not a host"] })), ctx("ag_a"))).status).toBe(400);
		const ok = await any(Agent.PUT)(send("PUT", "/api/agent-authorization/agents/ag_a", JSON.stringify(PROFILE)), ctx("ag_a"));
		expect(ok.status).toBe(200);
		expect(fake.table("agentAuthorizationProfile")[0]).toMatchObject({ agentId: "ag_a", databaseConfigId: "cfg_a", ownerUserId: OWNER, models: ["gpt-4o-mini"] });
		const audited = JSON.stringify(mocked(writeAuditEvent).mock.calls);
		expect(audited).toContain("agent_authorization.profile.create");
		expect(audited).not.toContain("Drafts release notes");
	});

	it("never reaches another environment's agent or service", async () => {
		as(role("admin"));
		expect((await any(Agent.PUT)(send("PUT", "/api/agent-authorization/agents/ag_b", JSON.stringify(PROFILE)), ctx("ag_b"))).status).toBe(404);
		expect((await any(Agent.GET)(send("GET", "/api/agent-authorization/agents/ag_b"), ctx("ag_b"))).status).toBe(404);
		const grant = (resourceId: string) => any(Grants.POST)(send("POST", "/api/agent-authorization/agents/ag_a/grants", JSON.stringify({ resourceId, allTools: true, actions: ["read"], purpose: "Read pull requests" })), ctx("ag_a"));
		expect((await grant("res_b")).status).toBe(404);
		expect((await grant("res_a")).status).toBe(200);
		expect(fake.table("agentGrant").map((g) => [g.resourceId, g.actions])).toEqual([["res_a", ["read"]]]);
		expect((await any(Kill.POST)(send("POST", "/api/agent-authorization/agents/ag_b/kill", JSON.stringify({ reason: "Leaked token" })), ctx("ag_b"))).status).toBe(404);
		expect(fake.table("agentIdentity").find((a) => a.id === "ag_b")!.revokedAt).toBeNull();
	});

	it("pulls the kill switch with a reason, and shows the agent's state back", async () => {
		as(role("admin"));
		await any(Agent.PUT)(send("PUT", "/api/agent-authorization/agents/ag_a", JSON.stringify(PROFILE)), ctx("ag_a"));
		expect((await any(Kill.POST)(send("POST", "/api/agent-authorization/agents/ag_a/kill", "{bad"), ctx("ag_a"))).status).toBe(400);
		expect((await any(Kill.POST)(send("POST", "/api/agent-authorization/agents/ag_a/kill", JSON.stringify({ reason: "Leaked token" })), ctx("ag_a"))).status).toBe(200);
		const detail = await (await any(Agent.GET)(send("GET", "/api/agent-authorization/agents/ag_a"), ctx("ag_a"))).json();
		expect(detail.data.agent.profile.killedAt).toBeTruthy();
		expect(detail.data.matrix.killed).toBe(true);
		const list = await (await any(Overview.GET)(send("GET", "/api/agent-authorization"))).json();
		expect(list.data.summary).toMatchObject({ killed: 1 });
		expect(list.data.agents.map((a: { id: string }) => a.id)).toEqual(["ag_a"]);
	});
});

describe("reviews and elevations", () => {
	beforeEach(async () => {
		as(role("admin"));
		await any(Agent.PUT)(send("PUT", "/api/agent-authorization/agents/ag_a", JSON.stringify(PROFILE)), ctx("ag_a"));
	});

	it("lets the owner review their own agent without the reviewer permission, and refuses others", async () => {
		as(["agent_authorization.read"], "user_someone");
		expect((await any(Reviews.POST)(send("POST", "/api/agent-authorization/agents/ag_a/reviews", "{}"), ctx("ag_a"))).status).toBe(403);
		as(["agent_authorization.read"], OWNER);
		expect((await any(Reviews.POST)(send("POST", "/api/agent-authorization/agents/ag_a/reviews", "{bad"), ctx("ag_a"))).status).toBe(400);
		expect((await any(Reviews.POST)(send("POST", "/api/agent-authorization/agents/ag_a/reviews", JSON.stringify({ notes: "Still needed." })), ctx("ag_a"))).status).toBe(200);
		expect(fake.table("agentAccessReview")).toHaveLength(1);
	});

	it("records a person's request and refuses their own approval, then lets an approver decide", async () => {
		as(["agent_authorization.read", "agent_authorization.approve"], "user_requester");
		const body = { agentId: "ag_a", dimension: "model", target: "o3", justification: "Quarter-end analysis needs it." };
		expect((await any(Elevations.POST)(send("POST", "/api/agent-authorization/elevations", "{bad"))).status).toBe(400);
		const created = await any(Elevations.POST)(send("POST", "/api/agent-authorization/elevations", JSON.stringify(body)));
		expect(created.status).toBe(201);
		const id = (await created.json()).data.id;
		expect((await any(Elevation.POST)(send("POST", `/api/agent-authorization/elevations/${id}`, JSON.stringify({ decision: "approve" })), ctx(id))).status).toBe(403);
		as(["agent_authorization.read", "agent_authorization.approve"], OWNER);
		expect((await any(Elevation.POST)(send("POST", `/api/agent-authorization/elevations/${id}`, JSON.stringify({ decision: "approve" })), ctx(id))).status).toBe(403);
		as(["agent_authorization.read", "agent_authorization.approve"], "user_approver");
		expect((await any(Elevation.POST)(send("POST", `/api/agent-authorization/elevations/${id}`, JSON.stringify({ decision: "reject", reason: "" })), ctx(id))).status).toBe(400);
		const approved = await any(Elevation.POST)(send("POST", `/api/agent-authorization/elevations/${id}`, JSON.stringify({ decision: "approve", hours: 2 })), ctx(id));
		expect(approved.status).toBe(200);
		expect(fake.table("agentElevationRequest")[0]).toMatchObject({ status: "approved", reviewerUserId: "user_approver" });
		// The model is now allowed for this agent, until the elevation lapses.
		const sim = await (await any(Simulate.POST)(send("POST", "/api/agent-authorization/agents/ag_a/simulate", JSON.stringify({ kind: "model", target: "o3", environment: "production", estimatedCostUsd: 0.01 })), ctx("ag_a"))).json();
		expect(sim.data).toMatchObject({ outcome: "allow", reason: "model_approved" });
		// With no cost at all, the same call is refused: an unknown cost is never free.
		const unpriced = await (await any(Simulate.POST)(send("POST", "/api/agent-authorization/agents/ag_a/simulate", JSON.stringify({ kind: "model", target: "o3", environment: "production" })), ctx("ag_a"))).json();
		expect(unpriced.data).toMatchObject({ outcome: "deny", reason: "cost_unknown" });
	});
});
