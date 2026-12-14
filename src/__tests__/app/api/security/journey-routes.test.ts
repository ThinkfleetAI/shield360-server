/**
 * @jest-environment node
 *
 * SHIELD: security journey routes (app/api/security/journey).
 *
 *   - Reading needs risk.read; dismissing, restoring and assigning need
 *     policies.manage, never for an Auditor or a provider's staff.
 *   - Comments: those who manage, and a provider's staff member under a
 *     current grant (not one whose grant ended, not an Auditor).
 *   - The environment is the session's; one of another organisation is
 *     refused, and another environment's decisions and comments never show.
 *   - Malformed JSON, unknown recommendations, empty reasons and assignees
 *     outside the organisation are refused; changes are audited.
 *   - The journey is computed from the environment's real state.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of [
		"securityJourneyComment",
		"edgeInstance",
		"hostAgent",
		"emailConnector",
		"siemDestination",
		"threatIntelFeed",
		"alertChannel",
		"virtualPatchProtection",
		"virtualPatchVerification",
		"securityPlaybook",
		"redTeamRun",
		"organisationSsoConfig",
		"dataRetentionPolicy",
		"organisationUser",
		"user",
	]) {
		mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
	}
	mockDb.securityJourneyItem = model("securityJourneyItem", { defaults: () => ({ createdAt: new Date(), updatedAt: new Date(), dismissedAt: null, assigneeUserId: null, assignedAt: null }), unique: [["databaseConfigId", "recommendationId"]] });
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_a2: { id: "db_a2", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id as string] ?? null,
	};
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
let granted: string[] = ["*"];
let auditor = false;
let provider: { key: string | null; grantId: string | null; expiresAt: string | null; ended: boolean } | undefined;
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (permission: string, handler: (r: Request, c: unknown) => Promise<Response>) => async (r: Request, c: unknown) =>
		granted.includes("*") || granted.includes(permission) ? handler(r, c) : Response.json({ err: "forbidden" }, { status: 403 }),
}));
jest.mock("@/lib/licensing/enforcement", () => ({ withLicensedChange: (h: unknown) => h }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: async () => ({ kind: "user", userId: "user_a", organisationId: "org_a", permissions: new Set(granted), auditor: auditor ? { databaseConfigId: "db_a", expiresAt: null, ended: false } : undefined, provider }),
	allows: (grants: Iterable<string>, wanted: string) => {
		const list = Array.from(grants);
		return list.includes("*") || list.includes(wanted);
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: async () => ({ name: "Pat Provider", email: "pat@mssp.example" }) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/application-security/read", () => ({
	readApplicationSecurity: jest.fn(async (scope: { databaseConfigId: string }) => ({
		apps:
			scope.databaseConfigId === "db_a"
				? [
						{ app: "shop", runtime: { status: "monitoring", lastSeen: null }, waf: { status: "monitor", routes: [{ route: "/login", mode: "monitor", configured: null, reported: "monitor", reporting: true, lastSeen: null }] } },
						{ app: "api", runtime: { status: "not_reporting", lastSeen: null }, waf: { status: "none", routes: [] } },
					]
				: [],
		restricted: [],
		unavailable: [],
		codeTruncated: false,
		canContain: false,
		generatedAt: new Date().toISOString(),
	})),
}));
jest.mock("@/lib/security/patch-feed/exposure-read", () => ({ readExposures: jest.fn(async () => ({ exposures: [] })) }));
jest.mock("@/lib/security/rules/threshold", () => ({ countThresholdRules: jest.fn(async () => 0) }));

import * as Root from "@/app/api/security/journey/route";
import * as One from "@/app/api/security/journey/[id]/route";
import * as Comments from "@/app/api/security/journey/[id]/comments/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";

const session = requireCollectorSession as jest.Mock;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown) =>
	new Request("http://localhost/api/security/journey", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const RT = "detection.red_team";

beforeEach(async () => {
	resetDb();
	granted = ["*"];
	auditor = false;
	provider = undefined;
	(recordAuditEvent as jest.Mock).mockClear();
	session.mockResolvedValue([null, { databaseConfigId: "db_a", userId: "user_a" }]);
	await mockDb.organisationUser.create({ data: { organisationId: "org_a", userId: "user_b", role: "member", user: { name: "Bea", email: "bea@a.example" } } });
	await mockDb.organisationUser.create({ data: { organisationId: "org_a", userId: "user_p", role: "provider", user: { name: "Pat", email: "pat@mssp.example" } } });
	await mockDb.organisationUser.create({ data: { organisationId: "org_b", userId: "user_x", role: "member", user: { name: "Xi", email: "xi@b.example" } } });
});

describe("reading", () => {
	it("computes the journey from the environment's state", async () => {
		await mockDb.edgeInstance.create({ data: { databaseConfigId: "db_a" } });
		await mockDb.alertChannel.create({ data: { organisationId: "org_a", enabled: true, lastTestOk: true } });
		// Another organisation's SSO and channel count for nothing here.
		await mockDb.organisationSsoConfig.create({ data: { organisationId: "org_b", samlEnabled: true, enforceSso: true } });
		await mockDb.edgeInstance.create({ data: { databaseConfigId: "db_b" } });
		const res = await Root.GET(req("GET"));
		expect(res.status).toBe(200);
		const body = await res.json();
		const of = (id: string) => body.recommendations.find((r: { id: string }) => r.id === id);
		expect(of("visibility.first_app").check).toBe("done");
		expect(of("visibility.sdk_all_apps")).toMatchObject({ check: "in_progress", subjects: ["api"] });
		expect(of("protection.edge_deployed").check).toBe("done");
		expect(of("protection.edge_all_apps")).toMatchObject({ check: "in_progress", subjects: ["api"] });
		expect(of("protection.waf_block")).toMatchObject({ check: "todo", subjects: ["shop /login"] });
		expect(of("detection.alert_channel").check).toBe("done");
		expect(of("governance.sso_enforced").check).toBe("todo");
		expect(of("protection.kev_protected").check).toBe("not_applicable");
		expect(body.tier).toBe("starter");
		expect(body.canManage).toBe(true);
		// Members to assign: the organisation's own, never a provider's staff or another organisation's.
		expect(body.members.map((p: { userId: string }) => p.userId)).toEqual(["user_b"]);
	});

	it("needs risk.read, refuses another organisation's environment, and gives readers no members", async () => {
		granted = [];
		expect((await Root.GET(req("GET"))).status).toBe(403);
		granted = ["risk.read"];
		const res = await Root.GET(req("GET"));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ canManage: false, canComment: false, members: [] });
		session.mockResolvedValue([null, { databaseConfigId: "db_b", userId: "user_a" }]);
		expect((await Root.GET(req("GET"))).status).toBe(403);
	});

	it("a provider under a current grant reads and may comment, never manage", async () => {
		granted = ["risk.read", "managed_findings.create", "policies.manage"];
		provider = { key: "acme-mssp", grantId: "g1", expiresAt: null, ended: false };
		const body = await (await Root.GET(req("GET"))).json();
		expect(body).toMatchObject({ canManage: false, canComment: true, members: [] });
	});
});

describe("dismiss, restore, assign", () => {
	it("needs policies.manage, never an Auditor or a provider", async () => {
		granted = ["risk.read"];
		expect((await One.POST(req("POST", { action: "dismiss", reason: "later" }), ctx(RT))).status).toBe(403);
		granted = ["risk.read", "policies.manage"];
		auditor = true;
		expect((await One.POST(req("POST", { action: "dismiss", reason: "later" }), ctx(RT))).status).toBe(403);
		auditor = false;
		provider = { key: "acme-mssp", grantId: "g1", expiresAt: null, ended: false };
		expect((await One.POST(req("POST", { action: "dismiss", reason: "later" }), ctx(RT))).status).toBe(403);
		expect(mockDb.securityJourneyItem.rows).toHaveLength(0);
	});

	it("refuses malformed JSON, unknown recommendations and bad fields", async () => {
		expect((await One.POST(req("POST", "{nope"), ctx(RT))).status).toBe(400);
		expect((await One.POST(req("POST", { action: "dismiss", reason: "x" }), ctx("nope.nothing"))).status).toBe(404);
		const empty = await One.POST(req("POST", { action: "dismiss", reason: "   " }), ctx(RT));
		expect(empty.status).toBe(400);
		expect(await empty.json()).toMatchObject({ field: "reason" });
		expect((await One.POST(req("POST", { action: "dismiss", reason: "x".repeat(501) }), ctx(RT))).status).toBe(400);
		expect((await One.POST(req("POST", { action: "explode" }), ctx(RT))).status).toBe(400);
		expect((await One.POST(req("POST", { action: "assign", userId: "../etc" }), ctx(RT))).status).toBe(400);
		// Members of another organisation, and a provider's staff, cannot be assigned.
		expect((await One.POST(req("POST", { action: "assign", userId: "user_x" }), ctx(RT))).status).toBe(400);
		expect((await One.POST(req("POST", { action: "assign", userId: "user_p" }), ctx(RT))).status).toBe(400);
		expect(mockDb.securityJourneyItem.rows).toHaveLength(0);
	});

	it("dismisses with a reason, restores and assigns in this environment only, audited", async () => {
		expect((await One.POST(req("POST", { action: "dismiss", reason: "Red team is run by an outside firm" }), ctx(RT))).status).toBe(200);
		expect((await One.POST(req("POST", { action: "assign", userId: "user_b" }), ctx(RT))).status).toBe(200);
		expect(mockDb.securityJourneyItem.rows).toHaveLength(1);
		expect(mockDb.securityJourneyItem.rows[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a", recommendationId: RT, dismissedReason: "Red team is run by an outside firm", dismissedByUserId: "user_a", assigneeUserId: "user_b" });
		expect((recordAuditEvent as jest.Mock).mock.calls.map((c) => c[0].action)).toEqual(["security.journey.dismiss", "security.journey.assign"]);
		// The reason itself stays out of the audit log.
		expect(JSON.stringify((recordAuditEvent as jest.Mock).mock.calls)).not.toContain("outside firm");

		let body = await (await Root.GET(req("GET"))).json();
		expect(body.recommendations.find((r: { id: string }) => r.id === RT)).toMatchObject({ status: "dismissed", assignee: { userId: "user_b" } });
		expect(body.counts.dismissed).toBe(1);

		// Another environment of the same organisation sees none of it.
		session.mockResolvedValue([null, { databaseConfigId: "db_a2", userId: "user_a" }]);
		body = await (await Root.GET(req("GET"))).json();
		expect(body.recommendations.find((r: { id: string }) => r.id === RT)).toMatchObject({ status: "todo", assignee: null, dismissed: null });

		session.mockResolvedValue([null, { databaseConfigId: "db_a", userId: "user_a" }]);
		expect((await One.POST(req("POST", { action: "restore" }), ctx(RT))).status).toBe(200);
		expect(mockDb.securityJourneyItem.rows[0]).toMatchObject({ dismissedAt: null, dismissedReason: null });
	});
});

describe("comments", () => {
	it("a provider under a current grant comments; their name and provider are kept", async () => {
		granted = ["risk.read", "managed_findings.create"];
		provider = { key: "acme-mssp", grantId: "g1", expiresAt: null, ended: false };
		const res = await Comments.POST(req("POST", { body: "We can schedule this for you." }), ctx(RT));
		expect(res.status).toBe(201);
		expect(mockDb.securityJourneyComment.rows[0]).toMatchObject({ organisationId: "org_a", databaseConfigId: "db_a", recommendationId: RT, providerKey: "acme-mssp", authorName: "Pat Provider" });
		expect((recordAuditEvent as jest.Mock).mock.calls[0][0]).toMatchObject({ action: "security.journey.comment", metadata: { provider: "acme-mssp" } });
		const list = await (await Comments.GET(req("GET"), ctx(RT))).json();
		expect(list.comments).toEqual([expect.objectContaining({ body: "We can schedule this for you.", provider: "acme-mssp" })]);
		const view = await (await Root.GET(req("GET"))).json();
		expect(view.recommendations.find((r: { id: string }) => r.id === RT).comments).toBe(1);
	});

	it("an ended grant, an Auditor or a plain reader may not comment", async () => {
		granted = ["risk.read", "managed_findings.create"];
		provider = { key: "acme-mssp", grantId: "g1", expiresAt: null, ended: true };
		expect((await Comments.POST(req("POST", { body: "hi" }), ctx(RT))).status).toBe(403);
		provider = undefined;
		granted = ["risk.read"];
		expect((await Comments.POST(req("POST", { body: "hi" }), ctx(RT))).status).toBe(403);
		granted = ["*"];
		auditor = true;
		expect((await Comments.POST(req("POST", { body: "hi" }), ctx(RT))).status).toBe(403);
		expect(mockDb.securityJourneyComment.rows).toHaveLength(0);
	});

	it("refuses malformed or empty comments and unknown recommendations; lists only this environment's", async () => {
		expect((await Comments.POST(req("POST", "{"), ctx(RT))).status).toBe(400);
		expect((await Comments.POST(req("POST", { body: "" }), ctx(RT))).status).toBe(400);
		expect((await Comments.POST(req("POST", { body: "x".repeat(2001) }), ctx(RT))).status).toBe(400);
		expect((await Comments.POST(req("POST", { body: "hi" }), ctx("bogus"))).status).toBe(404);
		expect((await Comments.GET(req("GET"), ctx("bogus"))).status).toBe(404);
		await mockDb.securityJourneyComment.create({ data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a2", recommendationId: RT, authorName: "Other env", body: "elsewhere" } });
		expect((await (await Comments.GET(req("GET"), ctx(RT))).json()).comments).toEqual([]);
	});
});
