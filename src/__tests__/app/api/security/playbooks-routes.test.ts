/**
 * @jest-environment node
 *
 * SHIELD: SOAR playbook routes (app/api/security/playbooks).
 *
 *   - Reads need policies.read; changes need policies.manage; deciding an
 *     approval step and the auto-containment setting need policies.approve
 *     (change control's approver). An auditor reads only.
 *   - The environment is the session's; one from another organisation is refused.
 *   - Malformed JSON and invalid playbooks are 400s naming the field or step;
 *     a destructive step without an approval step before it is refused.
 *   - Channels must be the organisation's; automatic containment needs the
 *     setting on, four-eyes off and an approver.
 *   - Another environment's playbook or run is a 404.
 *   - A waiting run moves on when approved and records who approved it; a
 *     test run is a dry run that acts on nothing.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	mockDb.securityPlaybook = model("securityPlaybook", { defaults: () => ({ createdAt: new Date(), updatedAt: new Date(), suppressedRuns: 0, lastRunAt: null, containmentWindowAt: null, containmentCount: 0, templateKey: null, templateVersion: null, templateSlot: null }), unique: [["databaseConfigId", "templateSlot"]] });
	mockDb.securityPlaybookRun = model("securityPlaybookRun", {
		defaults: () => ({ createdAt: new Date(), updatedAt: new Date(), stepIndex: 0, context: {}, lockedUntil: null, approvalRequestedAt: null, finishedAt: null }),
		unique: [["playbookId", "triggerKey"]],
		relations: { playbook: (row: { playbookId: string }) => mockDb.securityPlaybook.rows.find((p: { id: string }) => p.id === row.playbookId) ?? null },
	});
	for (const name of ["securityPlaybookSettings", "alertChannel", "organisationUser", "threatIntelIndicator", "threatIntelFeed", "alertEvent", "policyChangeControl", "user", "auditEvent", "edgeInstance", "responseRule"]) {
		mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
	}
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } }, db_a2: { id: "db_a2", projectId: "proj_a", project: { organisationId: "org_a" } } })[
				where.id as string
			] ?? null,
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
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (permission: string, handler: (r: Request, c: unknown) => Promise<Response>) => async (r: Request, c: unknown) =>
		granted.includes("*") || granted.includes(permission) ? handler(r, c) : Response.json({ err: "forbidden" }, { status: 403 }),
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
let auditor = false;
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: async () => ({ kind: "user", userId: "user_admin", organisationId: "org_a", permissions: granted, auditor }),
	allows: (grants: string[], wanted: string) => grants.includes("*") || grants.includes(wanted),
	principalForBoundConfig: async () => ({ permissions: ["*"], auditor: false }),
}));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined), resolveActor: jest.fn(async () => ({ actorType: "user" })), organisationOfConfig: jest.fn(async () => "org_a") }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Root from "@/app/api/security/playbooks/route";
import * as One from "@/app/api/security/playbooks/[id]/route";
import * as TestRun from "@/app/api/security/playbooks/[id]/test/route";
import * as Runs from "@/app/api/security/playbooks/runs/route";
import * as Run from "@/app/api/security/playbooks/runs/[id]/route";
import * as Settings from "@/app/api/security/playbooks/settings/route";
import * as Templates from "@/app/api/security/playbooks/templates/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { initialState } from "@/lib/security/playbooks/engine";

const session = requireCollectorSession as jest.Mock;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown, url = "http://localhost/api/security/playbooks") =>
	new Request(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });

const valid = { name: "Escalate", trigger: { type: "detection", minSeverity: "critical" }, steps: [{ type: "notify", channelId: "ch_a" }] };

beforeEach(async () => {
	resetDb();
	granted = ["*"];
	auditor = false;
	session.mockResolvedValue([null, { databaseConfigId: "db_a", userId: "user_admin" }]);
	await mockDb.alertChannel.create({ data: { id: "ch_a", organisationId: "org_a", name: "On-call", type: "slack", enabled: true } });
	await mockDb.alertChannel.create({ data: { id: "ch_b", organisationId: "org_b", name: "Theirs", type: "webhook", enabled: true } });
});

describe("permissions and scope", () => {
	it("reads need policies.read, changes policies.manage, decisions policies.approve", async () => {
		granted = ["policies.read"];
		expect((await Root.GET(req("GET"))).status).toBe(200);
		expect((await Root.POST(req("POST", valid))).status).toBe(403);
		expect((await Settings.PUT(req("PUT", { allowAutoContain: true }))).status).toBe(403);
		granted = ["policies.read", "policies.manage"];
		expect((await Root.POST(req("POST", valid))).status).toBe(201);
		expect((await Settings.PUT(req("PUT", { allowAutoContain: true }))).status).toBe(403);
		expect((await Run.POST(req("POST", { decision: "approve" }), ctx("run_x"))).status).toBe(403);
		granted = [];
		expect((await Root.GET(req("GET"))).status).toBe(403);
	});

	it("an auditor reads but never changes", async () => {
		auditor = true;
		expect((await Root.GET(req("GET"))).status).toBe(200);
		expect((await Root.POST(req("POST", valid))).status).toBe(403);
	});

	it("refuses an environment of another organisation", async () => {
		session.mockResolvedValue([null, { databaseConfigId: "db_b", userId: "user_admin" }]);
		expect((await Root.GET(req("GET"))).status).toBe(403);
	});
});

describe("validation", () => {
	it("malformed JSON and invalid playbooks are 400s naming what is wrong", async () => {
		expect((await Root.POST(req("POST", "{nope"))).status).toBe(400);
		const bad = await Root.POST(req("POST", { ...valid, steps: [{ type: "notify" }] }));
		expect(bad.status).toBe(400);
		expect(await bad.json()).toMatchObject({ field: "channelId", step: 1 });
		const unapproved = await Root.POST(req("POST", { ...valid, steps: [{ type: "contain_block" }] }));
		expect(unapproved.status).toBe(400);
		expect(await unapproved.json()).toMatchObject({ field: "approval_required", step: 1 });
		expect((await One.PUT(req("PUT", valid), ctx("bad id!"))).status).toBe(400);
		expect((await Run.POST(req("POST", { decision: "maybe" }), ctx("run_1"))).status).toBe(400);
		expect((await Settings.PUT(req("PUT", { allowAutoContain: "yes" }))).status).toBe(400);
		expect((await TestRun.POST(req("POST", "[1"), ctx("pb_1"))).status).toBe(400);
	});

	it("a channel must be the organisation's, and a ticket a webhook or PagerDuty one", async () => {
		expect((await Root.POST(req("POST", { ...valid, steps: [{ type: "notify", channelId: "ch_b" }] }))).status).toBe(400);
		const ticket = await Root.POST(req("POST", { ...valid, steps: [{ type: "ticket", channelId: "ch_a" }] }));
		expect(ticket.status).toBe(400);
	});

	it("automatic containment needs the organisation's setting, four-eyes off and an approver", async () => {
		const auto = { ...valid, steps: [{ type: "contain_block", auto: true }] };
		expect((await Root.POST(req("POST", auto))).status).toBe(400);
		expect((await Settings.PUT(req("PUT", { allowAutoContain: true }))).status).toBe(200);
		expect((await Root.POST(req("POST", auto))).status).toBe(201);
		await mockDb.policyChangeControl.create({ data: { organisationId: "org_a", requireApproval: true, freezeUntil: null, freezeReason: "", requireComment: false } });
		expect((await Root.POST(req("POST", auto))).status).toBe(400);
		granted = ["policies.read", "policies.manage"];
		mockDb.policyChangeControl.rows.length = 0;
		expect((await Root.POST(req("POST", auto))).status).toBe(403);
	});
});

describe("playbooks", () => {
	it("creates in the session's environment, lists it with templates, and keeps other environments out", async () => {
		const created = await (await Root.POST(req("POST", valid))).json();
		expect(created).toMatchObject({ name: "Escalate", dryRun: true, enabled: true });
		expect(mockDb.securityPlaybook.rows[0]).toMatchObject({ databaseConfigId: "db_a", organisationId: "org_a", createdByUserId: "user_admin" });
		const list = await (await Root.GET(req("GET"))).json();
		expect(list.items).toHaveLength(1);
		expect(list.templates.map((t: { key: string }) => t.key)).toEqual(expect.arrayContaining(["block_bruteforce", "escalate_critical", "enrich_investigate_high"]));
		expect(list.channels.map((c: { id: string }) => c.id)).toEqual(["ch_a"]);

		session.mockResolvedValue([null, { databaseConfigId: "db_a2", userId: "user_admin" }]);
		expect((await One.PUT(req("PUT", valid), ctx(created.id))).status).toBe(404);
		expect((await One.DELETE(req("DELETE"), ctx(created.id))).status).toBe(404);
		expect((await (await Root.GET(req("GET"))).json()).items).toHaveLength(0);
	});

	it("a test run is a dry run: enrichment reads, nothing acts", async () => {
		const created = await (await Root.POST(req("POST", { ...valid, steps: [{ type: "enrich_intel" }, { type: "approval" }, { type: "notify", channelId: "ch_a" }] }))).json();
		const res = await TestRun.POST(req("POST", {}), ctx(created.id));
		expect(res.status).toBe(200);
		const run = await res.json();
		expect(run.dryRun).toBe(true);
		expect(run.status).toBe("succeeded");
		expect(run.steps.map((s: { status: string }) => s.status)).toEqual(["skipped", "dry_run", "dry_run"]);
	});
});

describe("approvals", () => {
	async function waitingRun(databaseConfigId = "db_a") {
		const pb = await mockDb.securityPlaybook.create({
			data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId, name: "Contain", description: "", enabled: true, dryRun: false, trigger: {}, steps: [], maxRunsPerHour: 10, containmentsPerHour: 3, updatedByUserId: "user_editor", createdByUserId: "user_editor" },
		});
		const steps = initialState([{ id: "s1", type: "approval" }, { id: "s2", type: "enrich_intel" }]).steps;
		steps[0] = { ...steps[0], status: "waiting_approval", startedAt: new Date().toISOString() };
		return mockDb.securityPlaybookRun.create({
			data: { playbookId: pb.id, organisationId: "org_a", projectId: "proj_a", databaseConfigId, triggerKey: "alert:1", triggerType: "detection", subject: { type: "alert", id: "a1", kind: "rasp.attack", title: "Attack", severity: "critical", link: "/x", target: "203.0.113.7" }, status: "waiting_approval", dryRun: false, steps, approvalRequestedAt: new Date() },
		});
	}

	it("approving moves the run on and records who approved", async () => {
		const run = await waitingRun();
		const res = await Run.POST(req("POST", { decision: "approve", comment: "go" }), ctx(run.id));
		expect(res.status).toBe(200);
		const view = await res.json();
		expect(view.status).toBe("succeeded");
		expect(view.steps[0]).toMatchObject({ status: "approved", decidedByUserId: "user_admin", comment: "go" });
		expect((await Run.POST(req("POST", { decision: "approve" }), ctx(run.id))).status).toBe(409);
	});

	it("denying ends the run", async () => {
		const run = await waitingRun();
		const view = await (await Run.POST(req("POST", { decision: "deny" }), ctx(run.id))).json();
		expect(view.status).toBe("denied");
		expect(view.steps[1]).toMatchObject({ status: "skipped", reason: "denied" });
	});

	it("another environment's run is not found, and addresses are shown only to those who may see them", async () => {
		const run = await waitingRun("db_a2");
		expect((await Run.GET(req("GET"), ctx(run.id))).status).toBe(404);
		session.mockResolvedValue([null, { databaseConfigId: "db_a2", userId: "user_admin" }]);
		granted = ["policies.read"];
		const view = await (await Run.GET(req("GET"), ctx(run.id))).json();
		expect(view.subject.target).toBe("203.0.113.0/24");
		const list = await (await Runs.GET(req("GET", undefined, "http://localhost/api/security/playbooks/runs?status=waiting_approval"))).json();
		expect(list.items).toHaveLength(1);
		expect((await Runs.GET(req("GET", undefined, "http://localhost/api/security/playbooks/runs?status=nope"))).status).toBe(400);
	});

	it("with four-eyes on, the playbook's last editor cannot approve its step", async () => {
		await mockDb.policyChangeControl.create({ data: { organisationId: "org_a", requireApproval: true, freezeUntil: null, freezeReason: "", requireComment: false } });
		const run = await waitingRun();
		mockDb.securityPlaybook.rows[0].updatedByUserId = "user_admin";
		expect((await Run.POST(req("POST", { decision: "approve" }), ctx(run.id))).status).toBe(403);
	});
});

// SHIELD: best-practice playbooks — adding one from the library.
describe("best-practice templates", () => {
	const url = "http://localhost/api/security/playbooks/templates";
	const add = (body: unknown) => Templates.POST(req("POST", body, url));

	it("needs policies.manage, like creating a playbook; an auditor and another organisation's environment are refused", async () => {
		granted = ["policies.read"];
		expect((await add({ key: "enrich_investigate_high" })).status).toBe(403);
		granted = ["*"];
		auditor = true;
		expect((await add({ key: "enrich_investigate_high" })).status).toBe(403);
		auditor = false;
		session.mockResolvedValue([null, { databaseConfigId: "db_b", userId: "user_admin" }]);
		expect((await add({ key: "enrich_investigate_high" })).status).toBe(403);
		expect(mockDb.securityPlaybook.rows).toHaveLength(0);
	});

	it("malformed JSON, unknown keys and invalid playbooks are 400s", async () => {
		expect((await add("{nope")).status).toBe(400);
		expect((await add([1, 2])).status).toBe(400);
		const unknown = await add({ key: "not_a_template" });
		expect(unknown.status).toBe(400);
		expect(await unknown.json()).toMatchObject({ field: "templateKey" });
		expect((await add({ key: "Bad Key!" })).status).toBe(400);
		const noChannel = await add({ key: "alert_prompt_injection" });
		expect(noChannel.status).toBe(400);
		expect(await noChannel.json()).toMatchObject({ field: "channelId", step: 1 });
		// Another organisation's channel is refused by the same check as a new playbook.
		expect((await add({ key: "alert_prompt_injection", channelId: "ch_b" })).status).toBe(400);
		expect(mockDb.securityPlaybook.rows).toHaveLength(0);
	});

	it("adds it to the session's environment in dry run, records the template and version, and audits it", async () => {
		const res = await add({ key: "alert_prompt_injection", channelId: "ch_a" });
		expect(res.status).toBe(201);
		const view = await res.json();
		expect(view).toMatchObject({ dryRun: true, enabled: true, templateKey: "alert_prompt_injection", templateVersion: 1 });
		expect(mockDb.securityPlaybook.rows[0]).toMatchObject({ databaseConfigId: "db_a", organisationId: "org_a", projectId: "proj_a", templateSlot: "alert_prompt_injection", createdByUserId: "user_admin" });
		expect(writeAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "playbook.create_from_template", targetId: view.id, metadata: expect.objectContaining({ templateKey: "alert_prompt_injection", templateVersion: 1, dryRun: true }) }), expect.objectContaining({ organisationId: "org_a" }));
	});

	it("never adds the same template twice to an environment, but another environment may have its own", async () => {
		const first = await (await add({ key: "enrich_investigate_high" })).json();
		const again = await add({ key: "enrich_investigate_high" });
		expect(again.status).toBe(409);
		expect(await again.json()).toMatchObject({ playbookId: first.id });
		// The unique slot refuses a racing second add that the read did not see.
		mockDb.securityPlaybook.rows[0].templateKey = "renamed_by_hand";
		const raced = await add({ key: "enrich_investigate_high" });
		expect(raced.status).toBe(409);
		expect(mockDb.securityPlaybook.rows).toHaveLength(1);
		session.mockResolvedValue([null, { databaseConfigId: "db_a2", userId: "user_admin" }]);
		expect((await add({ key: "enrich_investigate_high" })).status).toBe(201);
		expect(mockDb.securityPlaybook.rows.map((r: { databaseConfigId: string }) => r.databaseConfigId)).toEqual(["db_a", "db_a2"]);
	});

	it("takes the reviewed playbook, but a destructive step still needs approval or the organisation's automatic setting", async () => {
		const list = await (await Root.GET(req("GET"))).json();
		const t = list.templates.find((x: { key: string }) => x.key === "block_known_attacker");
		const unapproved = { ...t.input, steps: t.input.steps.filter((s: { type: string }) => s.type !== "approval") };
		expect((await add({ key: t.key, playbook: unapproved })).status).toBe(400);
		const auto = { ...unapproved, steps: unapproved.steps.map((s: { type: string }) => (s.type === "contain_block" ? { ...s, auto: true } : s)) };
		expect((await add({ key: t.key, playbook: auto })).status).toBe(400);
		const reviewed = await add({ key: t.key, playbook: { ...t.input, name: "Known attackers", dryRun: false } });
		expect(reviewed.status).toBe(201);
		expect(await reviewed.json()).toMatchObject({ name: "Known attackers", dryRun: false, templateKey: t.key });
	});

	it("the list says which templates were added and what the environment has", async () => {
		await mockDb.edgeInstance.create({ data: { databaseConfigId: "db_a", deviceId: "d1", name: "edge-1" } });
		await mockDb.responseRule.create({ data: { databaseConfigId: "db_a", trigger: "auth_failures", enabled: true } });
		await mockDb.responseRule.create({ data: { databaseConfigId: "db_a2", trigger: "path_scan", enabled: true } });
		await add({ key: "enrich_investigate_high" });
		const list = await (await Root.GET(req("GET"))).json();
		expect(list.readiness).toMatchObject({ edge: true, responseTriggers: ["auth_failures"], threatIntel: false });
		expect(list.items.find((p: { templateKey: string }) => p.templateKey === "enrich_investigate_high")).toMatchObject({ templateVersion: 1 });
	});
});
