/**
 * @jest-environment node
 */
// SHIELD: change control — the enforcement policy routes and the change
// control routes as deployed (permission checks and the audit wrapper
// included): saving with approval off is unchanged; with approval on a save
// becomes a pending change that someone else approves, exactly as submitted,
// only against the config it was made for; freezes answer 423 except for
// their exceptions; versions are recorded and can be restored; and nothing
// crosses organisations. Only the principal, the session, storage, the audit
// store and the licence are replaced.

const { createEnforcementDb } = require("../../../fixtures/enforcement-db");
let mockDb = createEnforcementDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
let principal: unknown = null;
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => principal),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "author", organisationId: "org-1" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => false),
	licenseAllowsChange: jest.fn(async () => ({ allowed: true })),
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));

import { GET as ORG_GET, PUT as ORG_PUT } from "@/app/api/compliance/enforcement-policy/route";
import { PUT as ENV_PUT } from "@/app/api/compliance/enforcement-policy/environment/route";
import { GET as CC_GET, PUT as CC_PUT } from "@/app/api/compliance/change-control/route";
import { GET as LIST } from "@/app/api/compliance/change-control/changes/route";
import { GET as ONE } from "@/app/api/compliance/change-control/changes/[id]/route";
import { POST as APPROVE } from "@/app/api/compliance/change-control/changes/[id]/approve/route";
import { POST as REJECT } from "@/app/api/compliance/change-control/changes/[id]/reject/route";
import { POST as WITHDRAW } from "@/app/api/compliance/change-control/changes/[id]/withdraw/route";
import { GET as VERSIONS } from "@/app/api/compliance/change-control/versions/route";
import { POST as REVERT } from "@/app/api/compliance/change-control/versions/[id]/revert/route";
import { PUT as LEGACY_PUT } from "@/app/api/collector/policy/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { DEFAULT_ENFORCEMENT_SETTINGS } from "@/lib/platform/collector/enforcement-settings";
import { useEntitlementProvider } from "@/lib/rbac/entitlements";
import { configHash } from "@/lib/platform/change-control/hash";

const POLICY = ["policies.read", "policies.manage", "collector.read", "collector.policy"];
const APPROVER = [...POLICY, "policies.approve"];
const ADMIN = [...APPROVER, "organisation.manage"];

const as = (userId: string, permissions: string[], organisationId = "org-1", kind: "user" | "api_key" = "user") => {
	principal = { kind, userId, organisationId, roleKey: "custom", permissions: new Set(permissions) };
};

const req = (path: string, method: string, body?: unknown, raw?: string) =>
	new Request(`http://localhost${path}`, {
		method,
		headers: { "content-type": "application/json" },
		body: method === "GET" ? undefined : raw ?? (body === undefined ? undefined : JSON.stringify(body)),
	});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const audited = () => (writeAuditEvent as jest.Mock).mock.calls.map(([record]) => record);
const actions = () => audited().map((r) => r.action);

const ORG = "/api/compliance/enforcement-policy";
const ENV = "/api/compliance/enforcement-policy/environment";
const CC = "/api/compliance/change-control";
const next = (value = "block") => ({ ...DEFAULT_ENFORCEMENT_SETTINGS, "sensitive.all.default": value });

async function settings(body: unknown) {
	const who = principal;
	as("admin", ADMIN);
	const res = await CC_PUT(req(CC, "PUT", body));
	principal = who;
	return res;
}

async function submit(value = "block", extra: Record<string, unknown> = {}) {
	as("author", POLICY);
	const res = await ORG_PUT(req(ORG, "PUT", { settings: next(value), ...extra }));
	return { res, body: await res.json() };
}

const stored = () => mockDb.state.enforcementPolicy.get("org-1").settings as string;

beforeEach(() => {
	jest.clearAllMocks();
	useEntitlementProvider(null);
	mockDb = createEnforcementDb();
	mockDb.addConfig({ id: "prod", environment: "production", createdAt: new Date(1), projectName: "Web" });
	mockDb.addConfig({ id: "other", organisationId: "org-2", createdAt: new Date(2) });
	for (const id of ["admin", "author", "approver", "exempt", "stranger"]) mockDb.addUser({ id, organisationId: id === "stranger" ? "org-2" : "org-1" });
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "author", databaseConfigId: "prod" }]);
});

describe("approval off (the default)", () => {
	it("saves at once, as before, and records the change as a version over a baseline", async () => {
		const { res, body } = await submit("block");
		expect(res.status).toBe(200);
		expect(body.settings["sensitive.all.default"]).toBe("block");
		expect(mockDb.state.pending).toHaveLength(0);
		expect(mockDb.state.versions.map((v: { version: number; change: string }) => [v.version, v.change])).toEqual([
			[1, "baseline"],
			[2, "updated"],
		]);
		expect(actions()).toContain("compliance.enforcement_policy.update");
	});

	it("keeps a comment on the version, and refuses a missing one when comments are required", async () => {
		await settings({ commentMode: "required" });
		const refused = await submit("block");
		expect(refused.res.status).toBe(400);
		expect(refused.body.code).toBe("comment_required");
		expect(mockDb.enforcementPolicy.update).not.toHaveBeenCalled();
		const ok = await submit("block", { changeComment: "Tighten before audit" });
		expect(ok.res.status).toBe(200);
		expect(mockDb.state.versions.at(-1).comment).toBe("Tighten before audit");
	});
});

describe("approval on", () => {
	beforeEach(async () => {
		expect((await settings({ requireApproval: true })).status).toBe(200);
	});

	it("turns a save into a pending change and applies nothing", async () => {
		await ORG_GET(req(ORG, "GET")); // makes the organisation's policy
		const before = stored();
		const { res, body } = await submit("block", { changeComment: "Block by default" });
		expect(res.status).toBe(202);
		expect(body.submittedForApproval).toBe(true);
		expect(body.pendingChange).toMatchObject({
			targetType: "enforcement_policy",
			targetId: "org-1",
			status: "pending",
			comment: "Block by default",
			canWithdraw: true,
			canDecide: false,
			diff: [{ path: "sensitive.all.default", before: "off", after: "block" }],
		});
		expect(stored()).toBe(before);
		const row = mockDb.state.pending[0];
		expect(row.payload).toBe(JSON.stringify(next("block")));
		expect(row.baseHash).toBe(configHash(JSON.parse(before)));
		const submitted = audited().find((r) => r.action === "policy-change.submit");
		expect(submitted.metadata).toMatchObject({ target: "enforcement_policy", changes: "sensitive.all.default", hasComment: true });
		// The comment stays on the change, out of the audit record.
		expect(JSON.stringify(submitted.metadata)).not.toContain("Block by default");
	});

	it("refuses a save that changes nothing", async () => {
		await ORG_GET(req(ORG, "GET"));
		const { res } = await submit("off");
		expect(res.status).toBe(400);
	});

	it("never lets the author approve their own change, nor an API key, nor a role without the permission", async () => {
		const { body } = await submit("block");
		const id = body.pendingChange.id;
		as("author", APPROVER);
		let res = await APPROVE(req(`${CC}/changes/${id}/approve`, "POST", {}), ctx(id));
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe("self_approval");
		as("approver", APPROVER, "org-1", "api_key");
		expect((await APPROVE(req(`${CC}/changes/${id}/approve`, "POST", {}), ctx(id))).status).toBe(403);
		as("approver", POLICY);
		expect((await APPROVE(req(`${CC}/changes/${id}/approve`, "POST", {}), ctx(id))).status).toBe(403);
		expect(mockDb.state.pending[0].status).toBe("pending");
		expect(stored()).not.toContain('"sensitive.all.default":"block"');
	});

	it("applies exactly the submitted payload when someone else approves, and records who", async () => {
		const { body } = await submit("block", { changeComment: "why" });
		const id = body.pendingChange.id;
		as("approver", APPROVER);
		const res = await APPROVE(req(`${CC}/changes/${id}/approve`, "POST", { comment: "ok", settings: next("off") }), ctx(id));
		expect(res.status).toBe(200);
		expect((await res.json()).pendingChange).toMatchObject({ status: "applied", decidedBy: "approver@example.com", decisionComment: "ok" });
		// Byte for byte what was submitted; the body's own settings are ignored.
		expect(stored()).toBe(mockDb.state.pending[0].payload);
		const version = mockDb.state.versions.at(-1);
		expect(version).toMatchObject({ source: "approval", approvedByUserId: "approver", changedByUserId: "author", comment: "why", pendingChangeId: id });
		// What the environments enforce follows.
		expect(mockDb.state.collectorPolicy.get("prod")).toMatchObject({ aiGuard: "block" });
		expect(actions()).toEqual(expect.arrayContaining(["policy-change.approve", "policy-change.apply"]));
		// Decided once.
		expect((await APPROVE(req(`${CC}/changes/${id}/approve`, "POST", {}), ctx(id))).status).toBe(409);
	});

	it("marks a change stale (409) when the policy changed after it was submitted", async () => {
		const first = (await submit("block")).body.pendingChange.id;
		const second = (await submit("warn")).body.pendingChange.id;
		as("approver", APPROVER);
		expect((await APPROVE(req(`${CC}/changes/${second}/approve`, "POST", {}), ctx(second))).status).toBe(200);
		const applied = stored();
		const res = await APPROVE(req(`${CC}/changes/${first}/approve`, "POST", {}), ctx(first));
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("stale");
		expect(stored()).toBe(applied);
		expect(mockDb.state.pending.find((p: { id: string }) => p.id === first).status).toBe("stale");
		expect(actions()).toContain("policy-change.stale");
	});

	it("refuses a payload that no longer matches its hash", async () => {
		const id = (await submit("block")).body.pendingChange.id;
		mockDb.state.pending[0].payload = JSON.stringify(next("warn"));
		as("approver", APPROVER);
		expect((await APPROVE(req(`${CC}/changes/${id}/approve`, "POST", {}), ctx(id))).status).toBe(409);
		expect(stored()).not.toContain('"sensitive.all.default":"warn"');
	});

	it("needs a reason to reject, and only the author withdraws", async () => {
		const id = (await submit("block")).body.pendingChange.id;
		as("approver", APPROVER);
		expect((await REJECT(req(`${CC}/changes/${id}/reject`, "POST", {}), ctx(id))).status).toBe(400);
		expect((await REJECT(req(`${CC}/changes/${id}/reject`, "POST", undefined, "{bad"), ctx(id))).status).toBe(400);
		expect((await WITHDRAW(req(`${CC}/changes/${id}/withdraw`, "POST"), ctx(id))).status).toBe(403);
		const res = await REJECT(req(`${CC}/changes/${id}/reject`, "POST", { comment: "Too broad" }), ctx(id));
		expect(res.status).toBe(200);
		expect((await res.json()).pendingChange).toMatchObject({ status: "rejected", decisionComment: "Too broad" });
		const other = (await submit("warn")).body.pendingChange.id;
		as("author", POLICY);
		const withdrawn = await WITHDRAW(req(`${CC}/changes/${other}/withdraw`, "POST"), ctx(other));
		expect(withdrawn.status).toBe(200);
		expect((await withdrawn.json()).pendingChange.status).toBe("withdrawn");
		expect(actions()).toEqual(expect.arrayContaining(["policy-change.reject", "policy-change.withdraw"]));
	});

	it("submits an environment's overrides and applies them to that environment only", async () => {
		as("author", POLICY);
		const res = await ENV_PUT(req(ENV, "PUT", { overrides: { "sensitive.proxy.default": "block" } }));
		expect(res.status).toBe(202);
		const change = (await res.json()).pendingChange;
		expect(change).toMatchObject({ targetType: "enforcement_override", targetId: "prod", databaseConfigId: "prod", title: "Web / production" });
		expect(mockDb.state.overrides.has("prod")).toBe(false);
		as("approver", APPROVER);
		expect((await APPROVE(req(`${CC}/changes/${change.id}/approve`, "POST", {}), ctx(change.id))).status).toBe(200);
		expect(JSON.parse(mockDb.state.overrides.get("prod").overrides)).toEqual({ "sensitive.proxy.default": "block" });
	});

	it("lists and counts the organization's pending changes", async () => {
		await submit("block");
		as("approver", APPROVER);
		const list = await (await LIST(req(`${CC}/changes`, "GET"))).json();
		expect(list.changes).toHaveLength(1);
		expect(list.changes[0].canDecide).toBe(true);
		expect((await LIST(req(`${CC}/changes?status=nope`, "GET"))).status).toBe(400);
		const view = await (await CC_GET(req(CC, "GET"))).json();
		expect(view).toMatchObject({ pendingCount: 1, canApprove: true, canManage: false });
		expect(view.members).toBeUndefined();
	});

	it("sends older clients' enforcement changes to Compliance -> Policies", async () => {
		as("author", POLICY);
		const res = await LEGACY_PUT(req("/api/collector/policy", "PUT", { browsing: "domains", netObserve: true, aiGuard: "block" }));
		expect(res.status).toBe(409);
		expect(mockDb.state.overrides.has("prod")).toBe(false);
	});
});

describe("change freeze", () => {
	const freeze = (extra: Record<string, unknown> = {}) => settings({ freeze: { enabled: true, reason: "Quarter-end close", exceptionUserIds: ["exempt"], ...extra } });

	it("answers 423 with its reason, and lets its exceptions through", async () => {
		expect((await freeze()).status).toBe(200);
		const { res, body } = await submit("block");
		expect(res.status).toBe(423);
		expect(body).toMatchObject({ code: "change_freeze", freeze: { reason: "Quarter-end close" } });
		expect(body.err).toContain("Quarter-end close");
		as("exempt", POLICY);
		expect((await ORG_PUT(req(ORG, "PUT", { settings: next("block") }))).status).toBe(200);
		expect(actions()).toContain("change-control.freeze.start");
	});

	it("stops approving too, and not before its window starts", async () => {
		await settings({ requireApproval: true });
		const id = (await submit("block")).body.pendingChange.id;
		await freeze();
		as("approver", APPROVER);
		expect((await APPROVE(req(`${CC}/changes/${id}/approve`, "POST", {}), ctx(id))).status).toBe(423);
		expect(mockDb.state.pending[0].status).toBe("pending");
		await freeze({ startsAt: new Date(Date.now() + 86_400_000).toISOString() });
		expect((await APPROVE(req(`${CC}/changes/${id}/approve`, "POST", {}), ctx(id))).status).toBe(200);
	});

	it("validates its settings", async () => {
		expect((await settings({ freeze: { enabled: true, reason: "" } })).status).toBe(400);
		expect((await settings({ freeze: { enabled: true, reason: "x", exceptionUserIds: ["stranger"] } })).status).toBe(400);
		expect((await settings({ freeze: { enabled: true, reason: "x", startsAt: "2026-10-20T00:00:00Z", endsAt: "2026-10-19T00:00:00Z" } })).status).toBe(400);
		expect((await settings({ commentMode: "sometimes" })).status).toBe(400);
		expect((await settings({ surprise: true })).status).toBe(400);
		as("admin", ADMIN);
		expect((await CC_PUT(req(CC, "PUT", undefined, "{bad"))).status).toBe(400);
	});

	it("needs Manage the organization to change, and the plan to turn protection on", async () => {
		as("author", POLICY);
		expect((await CC_PUT(req(CC, "PUT", { requireApproval: true }))).status).toBe(403);
		useEntitlementProvider({ includes: async () => false });
		expect((await settings({ requireApproval: true })).status).toBe(402);
		// Turning it off never needs the plan.
		expect((await settings({ requireApproval: false })).status).toBe(200);
	});
});

describe("versions and revert", () => {
	it("lists versions with diffs and restores an earlier one as a new version", async () => {
		await submit("block");
		await submit("warn");
		as("author", POLICY);
		const listed = await (await VERSIONS(req(`${CC}/versions?scope=organisation`, "GET"))).json();
		expect(listed.versions.map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
		expect(listed.versions[0]).toMatchObject({ current: true, diff: [{ path: "sensitive.all.default", before: "block", after: "warn" }] });
		const v2 = listed.versions[1];
		const res = await REVERT(req(`${CC}/versions/${v2.id}/revert`, "POST", { changeComment: "Back" }), ctx(v2.id));
		expect(res.status).toBe(200);
		expect(JSON.parse(stored())["sensitive.all.default"]).toBe("block");
		expect(mockDb.state.versions.at(-1)).toMatchObject({ version: 4, change: "reverted", revertedFromVersion: 2, comment: "Back" });
		expect(actions()).toContain("compliance.enforcement_policy.revert");
		// Already what applies.
		expect((await REVERT(req(`${CC}/versions/${v2.id}/revert`, "POST", {}), ctx(v2.id))).status).toBe(409);
	});

	it("goes through approval when approval is required", async () => {
		await submit("block");
		await settings({ requireApproval: true });
		as("author", POLICY);
		const baseline = mockDb.state.versions.find((v: { version: number }) => v.version === 1);
		const res = await REVERT(req(`${CC}/versions/${baseline.id}/revert`, "POST", {}), ctx(baseline.id));
		expect(res.status).toBe(202);
		const change = (await res.json()).pendingChange;
		expect(change).toMatchObject({ operation: "revert", status: "pending" });
		expect(JSON.parse(stored())["sensitive.all.default"]).toBe("block");
		as("approver", APPROVER);
		expect((await APPROVE(req(`${CC}/changes/${change.id}/approve`, "POST", {}), ctx(change.id))).status).toBe(200);
		expect(JSON.parse(stored())["sensitive.all.default"]).toBe("off");
		expect(mockDb.state.versions.at(-1)).toMatchObject({ change: "reverted", revertedFromVersion: 1, approvedByUserId: "approver" });
	});

	it("refuses malformed ids and unknown scopes", async () => {
		as("author", POLICY);
		expect((await REVERT(req(`${CC}/versions/x/revert`, "POST", {}), ctx("../x"))).status).toBe(404);
		expect((await VERSIONS(req(`${CC}/versions?scope=everything`, "GET"))).status).toBe(400);
	});
});

describe("tenancy", () => {
	it("never shows, decides or withdraws another organization's change, nor restores its versions", async () => {
		await settings({ requireApproval: true });
		const id = (await submit("block")).body.pendingChange.id;
		await settings({ requireApproval: false });
		await submit("warn");
		const version = mockDb.state.versions[0].id;
		as("stranger", ADMIN, "org-2");
		expect((await ONE(req(`${CC}/changes/${id}`, "GET"), ctx(id))).status).toBe(404);
		expect((await APPROVE(req(`${CC}/changes/${id}/approve`, "POST", {}), ctx(id))).status).toBe(404);
		expect((await REJECT(req(`${CC}/changes/${id}/reject`, "POST", { comment: "no" }), ctx(id))).status).toBe(404);
		expect((await WITHDRAW(req(`${CC}/changes/${id}/withdraw`, "POST"), ctx(id))).status).toBe(404);
		expect((await REVERT(req(`${CC}/versions/${version}/revert`, "POST", {}), ctx(version))).status).toBe(404);
		expect((await (await LIST(req(`${CC}/changes?status=all`, "GET"))).json()).changes).toEqual([]);
		expect(mockDb.state.pending[0].status).toBe("pending");
	});

	it("hides detection-rule changes from someone who may not read detection rules", async () => {
		mockDb.state.pending.push({
			id: "det1", organisationId: "org-1", projectId: "proj-org-1", databaseConfigId: "prod", targetType: "detection_rule", targetId: "r1", operation: "update",
			revertOfVersion: null, title: "Rule", payload: "{}", payloadHash: "x", baseHash: "y", diff: [], authorUserId: "author", comment: "", status: "pending",
			decidedByUserId: null, decidedAt: null, decisionComment: "", appliedAt: null, createdAt: new Date(), updatedAt: new Date(),
		});
		as("approver", ["policies.read", "policies.approve"]);
		expect((await (await LIST(req(`${CC}/changes`, "GET"))).json()).changes).toEqual([]);
		expect((await ONE(req(`${CC}/changes/det1`, "GET"), ctx("det1"))).status).toBe(404);
		expect((await APPROVE(req(`${CC}/changes/det1/approve`, "POST", {}), ctx("det1"))).status).toBe(404);
	});
});
