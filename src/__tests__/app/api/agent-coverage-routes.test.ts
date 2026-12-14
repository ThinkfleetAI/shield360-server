/**
 * @jest-environment node
 *
 * SHIELD: agent identity coverage — the API. Reading the all-agents list
 * needs agent_authorization.read; assigning an inventory agent's owner and
 * reassigning a gateway agent's owner need agent_authorization.manage. The
 * environment is always the caller's own (never from the body): another
 * environment's agent is not found and its records are never written. The
 * owner must be an active member of the organisation. Malformed JSON is a
 * 400, and both changes are audited with ids, never names.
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
jest.mock("@/lib/platform/governance/inventory", () => ({ getInventory: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/least-privilege", () => ({
	...jest.requireActual("@/lib/platform/agent-gateway/least-privilege"),
	leastPrivilege: jest.fn(async () => ({ lookbackDays: 90, agents: 1, grants: 1, findings: [{ agentId: "ag_a", agentName: "release-notes-writer", issue: "idle-agent", lastUsedAt: null }] })),
}));

import * as Coverage from "@/app/api/agent-authorization/coverage/route";
import * as Owner from "@/app/api/agent-authorization/agents/[id]/owner/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { getInventory } from "@/lib/platform/governance/inventory";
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

function as(permissions: string[] | null, userId = "user_a") {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
}
const send = (method: string, path: string, body?: string) => new Request(`http://localhost${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body }) });
const ctx = (id: string) => ({ params: { id } });
const codingAgent = {
	key: "tool:claudecode",
	type: "tool",
	name: "Claude Code",
	active: true,
	lastSeen: "2026-10-13T00:00:00.000Z",
	evidence: [{ source: "collector_usage", name: "Claude Code", count: 4, unit: "responses", first: null, last: null }],
	status: "not_covered",
	record: null,
};

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" }, { id: "proj_b", organisationId: "org_b" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	t("user").push(
		{ id: "user_owner", email: "owner@northwind.example", name: "Owner Person" },
		{ id: "user_next", email: "next@northwind.example", name: "Next Owner" },
		{ id: "user_aud", email: "aud@x.example", name: "Aud" },
		{ id: "user_b", email: "b@other.example", name: "Other Org" }
	);
	t("organisationUser").push(
		{ organisationId: "org_a", userId: "user_next", role: "member" },
		{ organisationId: "org_a", userId: "user_aud", role: "auditor" },
		{ organisationId: "org_b", userId: "user_b", role: "member" }
	);
	t("agentIdentity").push(
		{ id: "ag_a", name: "release-notes-writer", description: "", databaseConfigId: "cfg_a", revokedAt: null, lastUsedAt: null },
		{ id: "ag_b", name: "other", description: "", databaseConfigId: "cfg_b", revokedAt: null, lastUsedAt: null }
	);
	// user_owner has left org_a: ag_a is orphaned.
	t("agentAuthorizationProfile").push({
		id: "p_a",
		agentId: "ag_a",
		databaseConfigId: "cfg_a",
		ownerUserId: "user_owner",
		purpose: "Drafts release notes from merged pull requests.",
		riskTier: "low",
		models: [],
		destinations: [],
		environments: [],
		reviewIntervalDays: 90,
		lastReviewedAt: null,
		killedAt: null,
		orphanAlertedOwnerId: "user_owner",
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	t("agentAuthorizationProfile").push({ id: "p_b", agentId: "ag_b", databaseConfigId: "cfg_b", ownerUserId: "user_b", purpose: "x", killedAt: null, createdAt: new Date(), updatedAt: new Date(), reviewIntervalDays: 90 });
	mocked(getInventory).mockResolvedValue({ assets: [codingAgent], unavailable: [] });
});

describe("reading every agent", () => {
	it("lists gateway and inventory agents with owner state, permissions and flags for a reader, without the owner choices", async () => {
		as(["agent_authorization.read"]);
		const res = await any(Coverage.GET)(send("GET", "/api/agent-authorization/coverage"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		const { data } = await res.json();
		expect(data.rows.map((r: { key: string; source: string; owner: { state: string } }) => [r.key, r.source, r.owner.state])).toEqual([
			["gateway:ag_a", "gateway", "orphaned"],
			["tool:claudecode", "coding_agent", "none"],
		]);
		expect(data.rows[0]).toMatchObject({ permissions: { governed: true }, overPrivilege: ["idle-agent"] });
		expect(data.rows[1].permissions).toEqual({ governed: false });
		expect(data.summary).toMatchObject({ agents: 2, ownerless: 1, orphaned: 1, overPrivileged: 1 });
		expect(data).toMatchObject({ canManage: false, owners: [], unavailable: [] });
		// Another environment's agent is never listed.
		expect(JSON.stringify(data)).not.toContain("ag_b");
	});

	it("still lists gateway agents when the inventory cannot be read, and says so", async () => {
		as(role("admin"));
		mocked(getInventory).mockRejectedValueOnce(new Error("clickhouse down"));
		const { data } = await (await any(Coverage.GET)(send("GET", "/api/agent-authorization/coverage"))).json();
		expect(data.unavailable).toEqual(["inventory"]);
		expect(data.rows).toHaveLength(1);
		expect(data.owners.map((o: { id: string }) => o.id)).toEqual(["user_next"]);
	});

	it("refuses anyone without the read permission, and anyone not signed in", async () => {
		as(role("member"));
		expect((await any(Coverage.GET)(send("GET", "/api/agent-authorization/coverage"))).status).toBe(403);
		as(null);
		expect((await any(Coverage.GET)(send("GET", "/api/agent-authorization/coverage"))).status).toBe(401);
	});
});

describe("assigning an inventory agent's owner", () => {
	const put = (body: string) => any(Coverage.PUT)(send("PUT", "/api/agent-authorization/coverage", body));

	it("needs the manage permission", async () => {
		for (const key of ["compliance", "analyst", "viewer"]) {
			as(role(key));
			expect((await put(JSON.stringify({ key: "tool:claudecode", ownerUserId: "user_next" }))).status).toBe(403);
		}
		expect(fake.table("aiInventoryRecord")).toEqual([]);
	});

	it("refuses malformed JSON, a gateway or malformed key, and an owner who is not an active member here", async () => {
		as(role("admin"));
		expect((await put("{bad")).status).toBe(400);
		expect((await put(JSON.stringify([]))).status).toBe(400);
		expect((await put(JSON.stringify({ key: "gateway:ag_a", ownerUserId: "user_next" }))).status).toBe(400);
		expect((await put(JSON.stringify({ key: "model:gpt-4o", ownerUserId: "user_next" }))).status).toBe(400);
		expect((await put(JSON.stringify({ key: "tool:claudecode", ownerUserId: "../x" }))).status).toBe(400);
		for (const ownerUserId of ["user_aud", "user_b", "user_owner", "nobody"]) expect((await put(JSON.stringify({ key: "tool:claudecode", ownerUserId }))).status).toBe(400);
		expect(fake.table("aiInventoryRecord")).toEqual([]);
	});

	it("writes the caller's environment only, ignoring a config in the body, and audits ids not names", async () => {
		as(role("admin"));
		const res = await put(JSON.stringify({ key: "tool:claudecode", ownerUserId: "user_next", databaseConfigId: "cfg_b" }));
		expect(res.status).toBe(200);
		expect(fake.table("aiInventoryRecord")).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", assetKey: "tool:claudecode", ownerUserId: "user_next", owner: "Next Owner" })]);
		const audited = JSON.stringify(mocked(writeAuditEvent).mock.calls);
		expect(audited).toContain("agent_authorization.owner.assign");
		expect(audited).toContain("user_next");
		expect(audited).not.toContain("Next Owner");
		expect(audited).not.toContain("next@northwind.example");
	});
});

describe("reassigning a gateway agent's owner", () => {
	const post = (id: string, body: string) => any(Owner.POST)(send("POST", `/api/agent-authorization/agents/${id}/owner`, body), ctx(id));

	it("needs the manage permission", async () => {
		as(["agent_authorization.read", "agent_authorization.review", "agent_authorization.approve"]);
		expect((await post("ag_a", JSON.stringify({ ownerUserId: "user_next" }))).status).toBe(403);
		expect(fake.table("agentAuthorizationProfile")[0].ownerUserId).toBe("user_owner");
	});

	it("refuses malformed JSON and ids, an inactive owner, and another environment's agent", async () => {
		as(role("admin"));
		expect((await post("ag_a", "{bad")).status).toBe(400);
		expect((await post("ag a", JSON.stringify({ ownerUserId: "user_next" }))).status).toBe(400);
		expect((await post("ag_a", JSON.stringify({}))).status).toBe(400);
		expect((await post("ag_a", JSON.stringify({ ownerUserId: "user_aud" }))).status).toBe(400);
		expect((await post("ag_a", JSON.stringify({ ownerUserId: "user_b" }))).status).toBe(400);
		expect((await post("ag_b", JSON.stringify({ ownerUserId: "user_next" }))).status).toBe(404);
		expect(fake.table("agentAuthorizationProfile").map((p) => p.ownerUserId)).toEqual(["user_owner", "user_b"]);
	});

	it("resolves the orphaned agent and audits both owners", async () => {
		as(role("admin"));
		const res = await post("ag_a", JSON.stringify({ ownerUserId: "user_next" }));
		expect(res.status).toBe(200);
		expect(fake.table("agentAuthorizationProfile")[0]).toMatchObject({ ownerUserId: "user_next", orphanAlertedOwnerId: null });
		const event = mocked(writeAuditEvent).mock.calls.map((c) => c[0]).find((e: { action: string }) => e.action === "agent_authorization.owner.reassign");
		expect(event).toMatchObject({ targetId: "ag_a", metadata: expect.objectContaining({ ownerUserId: "user_next", previousOwnerUserId: "user_owner", wasOrphaned: true }) });
		const { data } = await (await any(Coverage.GET)(send("GET", "/api/agent-authorization/coverage"))).json();
		expect(data.rows[0].owner).toMatchObject({ state: "active", userId: "user_next" });
	});
});
