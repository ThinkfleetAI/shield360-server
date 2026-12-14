/**
 * @jest-environment node
 *
 * SHIELD: automation workflows — the routes and the live engine over an
 * in-memory database. Who may read, change and approve (401, 403), malformed
 * and invalid bodies (400), nothing reachable from another environment,
 * project or organization (404), automatic remediations only from someone who
 * may approve and never under four-eyes, approvals that need the action's own
 * permission and a second person under four-eyes, audit records, the alert
 * hook queueing one run per event, and the webhook step's address checks
 * (SSRF) and signature.
 */
const { createAlertsDb, model } = require("../../../fixtures/alerts-db");

const mockHolder: { db: any; fourEyes: boolean; actions: any; principalFor: any } = { db: null, fourEyes: false, actions: null, principalFor: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
	principalForBoundConfig: jest.fn(async (...args: unknown[]) => mockHolder.principalFor(...args)),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/platform/change-control/settings", () => ({ getChangeControl: jest.fn(async () => ({ requireApproval: mockHolder.fourEyes })) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// The live step catalog is tested below on its own; the routes get recording fakes.
jest.mock("@/lib/automation/steps", () => {
	const actual = jest.requireActual("@/lib/automation/steps");
	return {
		...actual,
		get liveStepActions() {
			return mockHolder.actions;
		},
	};
});

import * as Workflows from "@/app/api/alerting/workflows/route";
import * as WorkflowItem from "@/app/api/alerting/workflows/[id]/route";
import * as Runs from "@/app/api/alerting/workflows/runs/route";
import * as RunItem from "@/app/api/alerting/workflows/runs/[id]/route";
import * as Decision from "@/app/api/alerting/workflows/runs/[id]/decision/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { workflowsOnAlert } from "@/lib/automation/hook";
import { stepActions } from "@/lib/automation/steps";
import { encryptChannelSecret } from "@/lib/alerts/channels/types";
import { verifyWebhookSignature } from "@/lib/alerts/channels/signature";
import type { StepContext } from "@/lib/automation/engine";
import getMessage from "@/constants/messages";

process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "test-only-encryption-key-for-alerts";

const m = getMessage();
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
let db: any;
let calls: { type: string; actor: string | null }[];

function as(permissions: string[] | null, userId = "user_admin", organisationId = "org_a") {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId, organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
}

function req(method: string, path: string, body?: unknown, raw?: string) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
		json: async () => JSON.parse(text),
		text: async () => text,
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

const workflowBody = (over: Record<string, unknown> = {}) => ({
	name: "Contain attacks",
	dryRun: false,
	trigger: { type: "security", events: ["opened"] },
	steps: [{ type: "notify", channelId: "chn_slack" }, { type: "contain_agent" }],
	...over,
});

function seedWorkflow(over: Record<string, unknown> = {}) {
	const row = {
		id: `wf_${db.automationWorkflow.rows.length + 1}`,
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Seeded",
		description: "",
		enabled: true,
		dryRun: false,
		trigger: { type: "security", events: ["opened"], kinds: [] },
		conditions: { minSeverity: "info", services: [], environments: [], labels: [] },
		steps: [{ type: "contain_agent", auto: false, dryRun: false }, { type: "notify", channelId: "chn_slack" }],
		maxRunsPerHour: 10,
		remediationsPerHour: 3,
		remediationWindowAt: null,
		remediationCount: 0,
		suppressedRuns: 0,
		lastSuppressedAt: null,
		autoApprovedByUserId: null,
		createdByUserId: "user_editor",
		updatedByUserId: "user_editor",
		lastRunAt: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		...over,
	};
	db.automationWorkflow.rows.push(row);
	return row;
}

function seedWaitingRun(workflowId: string, over: Record<string, unknown> = {}) {
	const row = {
		id: `run_${db.automationRun.rows.length + 1}`,
		workflowId,
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		eventKey: `alert:evt_${db.automationRun.rows.length + 1}:opened`,
		event: "opened",
		subject: { type: "alert", id: "evt_1", kind: "rasp.attack", title: "SQL injection", severity: "critical", service: "checkout", link: "/alerts" },
		status: "waiting_approval",
		dryRun: false,
		steps: [
			{ type: "contain_agent", auto: false, dryRun: false, status: "waiting_approval" },
			{ type: "notify", channelId: "chn_slack", status: "pending" },
		],
		stepIndex: 0,
		attempts: 0,
		nextAttemptAt: null,
		lockedUntil: null,
		approvalRequestedAt: new Date(),
		originRunId: null,
		depth: 0,
		finishedAt: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		...over,
	};
	db.automationRun.rows.push(row);
	return row;
}

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createAlertsDb();
	db.automationWorkflow = model("automationWorkflow", { prefix: "wf", defaults: () => ({ createdAt: new Date(), updatedAt: new Date(), suppressedRuns: 0, remediationCount: 0, remediationWindowAt: null, lastRunAt: null, lastSuppressedAt: null }) });
	db.automationRun = model("automationRun", {
		prefix: "run",
		unique: [["workflowId", "eventKey"]],
		defaults: () => ({ stepIndex: 0, attempts: 0, nextAttemptAt: null, lockedUntil: null, approvalRequestedAt: null, finishedAt: null, createdAt: new Date(), updatedAt: new Date() }),
		relations: { workflow: (row: any) => db.automationWorkflow.rows.find((w: any) => w.id === row.workflowId) },
	});
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" }, { id: "proj_b", organisationId: "org_b", name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a_staging", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	db.user.rows.push({ id: "user_admin", email: "admin@a.example" }, { id: "user_editor", email: "editor@a.example" });
	db.alertChannel.rows.push(
		{ id: "chn_slack", organisationId: "org_a", name: "#ops", type: "slack", enabled: true, config: {}, secret: null },
		{ id: "chn_hook", organisationId: "org_a", name: "Runbook hook", type: "webhook", enabled: true, config: {}, secret: null },
		{ id: "chn_other", organisationId: "org_b", name: "Theirs", type: "webhook", enabled: true, config: {}, secret: null }
	);
	mockHolder.fourEyes = false;
	calls = [];
	const act = (type: string) => async (ctx: StepContext) => {
		calls.push({ type, actor: ctx.actorUserId });
		return { status: "done" };
	};
	mockHolder.actions = Object.fromEntries(["notify", "webhook", "open_incident", "investigate", "contain_agent", "edge_block"].map((t) => [t, act(t)]));
	mockHolder.principalFor = async (_kind: string, userId: string) => ({ kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(["agent_authorization.manage", "collector.manage"]) });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("permissions", () => {
	it("refuses the signed out and those without the permission", async () => {
		as(null);
		expect((await call(Workflows.GET, req("GET", "/api/alerting/workflows"))).status).toBe(401);
		as(["alerts.read"]);
		expect((await call(Workflows.GET, req("GET", "/api/alerting/workflows"))).status).toBe(403);
		expect((await call(Runs.GET, req("GET", "/api/alerting/workflows/runs"))).status).toBe(403);
		as(["automation.read"]);
		expect((await call(Workflows.GET, req("GET", "/api/alerting/workflows"))).status).toBe(200);
		expect((await call(Workflows.POST, req("POST", "/api/alerting/workflows", workflowBody())))).toMatchObject({ status: 403 });
		const wf = seedWorkflow();
		expect((await call(WorkflowItem.PUT, req("PUT", `/api/alerting/workflows/${wf.id}`, workflowBody()), { id: wf.id })).status).toBe(403);
		expect((await call(WorkflowItem.DELETE, req("DELETE", `/api/alerting/workflows/${wf.id}`), { id: wf.id })).status).toBe(403);
		const run = seedWaitingRun(wf.id);
		as(["automation.read", "automation.manage", "agent_authorization.manage"]);
		expect((await call(Decision.POST, req("POST", `/api/alerting/workflows/runs/${run.id}/decision`, { decision: "approve" }), { id: run.id })).status).toBe(403);
		expect(db.automationRun.rows[0].status).toBe("waiting_approval");
	});
});

describe("malformed input", () => {
	it("answers 400 to bodies that are not JSON", async () => {
		const wf = seedWorkflow();
		const run = seedWaitingRun(wf.id);
		expect((await call(Workflows.POST, req("POST", "/api/alerting/workflows", undefined, "{nope"))).status).toBe(400);
		expect((await call(WorkflowItem.PUT, req("PUT", `/api/alerting/workflows/${wf.id}`, undefined, "{nope"), { id: wf.id })).status).toBe(400);
		expect((await call(Decision.POST, req("POST", `/api/alerting/workflows/runs/${run.id}/decision`, undefined, "{nope"), { id: run.id })).status).toBe(400);
	});

	it("answers 400 to invalid workflows and decisions", async () => {
		expect(await call(Workflows.POST, req("POST", "/api/alerting/workflows", workflowBody({ steps: [{ type: "shell" }] })))).toEqual({ status: 400, body: { err: m.AUTOMATION_INVALID_STEP_TYPE(1) } });
		expect(await call(Workflows.POST, req("POST", "/api/alerting/workflows", workflowBody({ steps: [{ type: "notify", channelId: "chn_other" }] })))).toEqual({ status: 400, body: { err: m.AUTOMATION_INVALID_STEP_CHANNEL(1) } });
		expect(await call(Workflows.POST, req("POST", "/api/alerting/workflows", workflowBody({ steps: [{ type: "webhook", channelId: "chn_slack" }] })))).toEqual({ status: 400, body: { err: m.AUTOMATION_INVALID_STEP_WEBHOOK(1) } });
		const wf = seedWorkflow();
		const run = seedWaitingRun(wf.id);
		expect(await call(Decision.POST, req("POST", `/api/alerting/workflows/runs/${run.id}/decision`, { decision: "maybe" }), { id: run.id })).toEqual({ status: 400, body: { err: m.AUTOMATION_INVALID_DECISION } });
		expect((await call(Runs.GET, req("GET", "/api/alerting/workflows/runs?status=bogus"))).status).toBe(400);
		expect(db.automationWorkflow.rows).toHaveLength(1);
	});
});

describe("workflows", () => {
	it("creates in the caller's environment, never with secrets, and audits it", async () => {
		const res = await call(Workflows.POST, req("POST", "/api/alerting/workflows", { ...workflowBody(), organisationId: "org_b", databaseConfigId: "cfg_b" }));
		expect(res.status).toBe(201);
		const row = db.automationWorkflow.rows[0];
		expect(row).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", createdByUserId: "user_admin", autoApprovedByUserId: null });
		expect(JSON.stringify(row.steps)).not.toMatch(/https?:|secret/i);
		expect(mocked(writeAuditEvent)).toHaveBeenCalledWith(expect.objectContaining({ action: "automation.workflow.create", targetId: row.id }), expect.objectContaining({ actorId: "user_admin" }));
		const list = await call(Workflows.GET, req("GET", "/api/alerting/workflows"));
		expect(list.body.data.items.map((w: any) => w.id)).toEqual([row.id]);
		expect(list.body.data.channels.map((c: any) => c.id)).toEqual(["chn_slack", "chn_hook"]);
		expect(JSON.stringify(list.body.data.channels)).not.toMatch(/secret/);
	});

	it("lets only an approver mark a remediation automatic, and never under four-eyes", async () => {
		const auto = workflowBody({ steps: [{ type: "contain_agent", auto: true }] });
		as(["automation.read", "automation.manage"]);
		expect(await call(Workflows.POST, req("POST", "/api/alerting/workflows", auto))).toEqual({ status: 403, body: { err: m.AUTOMATION_AUTO_NEEDS_APPROVER } });
		as(["automation.read", "automation.manage", "automation.approve"]);
		mockHolder.fourEyes = true;
		expect(await call(Workflows.POST, req("POST", "/api/alerting/workflows", auto))).toEqual({ status: 400, body: { err: m.AUTOMATION_AUTO_FOUR_EYES } });
		mockHolder.fourEyes = false;
		expect((await call(Workflows.POST, req("POST", "/api/alerting/workflows", auto))).status).toBe(201);
		expect(db.automationWorkflow.rows[0].autoApprovedByUserId).toBe("user_admin");
	});

	it("reaches nothing in another environment, project or organization", async () => {
		const staging = seedWorkflow({ databaseConfigId: "cfg_a_staging" });
		const other = seedWorkflow({ organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b" });
		for (const wf of [staging, other]) {
			expect((await call(WorkflowItem.GET, req("GET", `/api/alerting/workflows/${wf.id}`), { id: wf.id })).status).toBe(404);
			expect((await call(WorkflowItem.PUT, req("PUT", `/api/alerting/workflows/${wf.id}`, workflowBody()), { id: wf.id })).status).toBe(404);
			expect((await call(WorkflowItem.DELETE, req("DELETE", `/api/alerting/workflows/${wf.id}`), { id: wf.id })).status).toBe(404);
			const run = seedWaitingRun(wf.id, { organisationId: wf.organisationId, projectId: wf.projectId, databaseConfigId: wf.databaseConfigId });
			expect((await call(RunItem.GET, req("GET", `/api/alerting/workflows/runs/${run.id}`), { id: run.id })).status).toBe(404);
			expect((await call(Decision.POST, req("POST", `/api/alerting/workflows/runs/${run.id}/decision`, { decision: "approve" }), { id: run.id })).status).toBe(404);
		}
		expect((await call(Runs.GET, req("GET", "/api/alerting/workflows/runs"))).body.data.items).toEqual([]);
		expect((await call(WorkflowItem.GET, req("GET", "/api/alerting/workflows/..%2Fx"), { id: "../x" })).status).toBe(404);
		expect(db.automationWorkflow.rows).toHaveLength(2);
	});

	it("updates and deletes its own", async () => {
		const wf = seedWorkflow();
		const res = await call(WorkflowItem.PUT, req("PUT", `/api/alerting/workflows/${wf.id}`, workflowBody({ name: "Renamed" })), { id: wf.id });
		expect(res.status).toBe(200);
		expect(db.automationWorkflow.rows[0]).toMatchObject({ name: "Renamed", updatedByUserId: "user_admin" });
		expect((await call(WorkflowItem.DELETE, req("DELETE", `/api/alerting/workflows/${wf.id}`), { id: wf.id })).status).toBe(200);
		expect(db.automationWorkflow.rows).toHaveLength(0);
		expect(mocked(writeAuditEvent)).toHaveBeenCalledWith(expect.objectContaining({ action: "automation.workflow.delete" }), expect.anything());
	});
});

describe("approvals", () => {
	it("needs the action's own permission to approve", async () => {
		const wf = seedWorkflow();
		const run = seedWaitingRun(wf.id);
		as(["automation.read", "automation.approve"]);
		expect(await call(Decision.POST, req("POST", `/api/alerting/workflows/runs/${run.id}/decision`, { decision: "approve" }), { id: run.id })).toEqual({ status: 403, body: { err: m.AUTOMATION_APPROVER_LACKS } });
		// Denying stops it and needs no more than the approve permission.
		const denied = await call(Decision.POST, req("POST", `/api/alerting/workflows/runs/${run.id}/decision`, { decision: "deny", comment: "not now" }), { id: run.id });
		expect(denied.status).toBe(200);
		expect(denied.body.data.status).toBe("denied");
		expect(calls).toEqual([]);
	});

	it("under four-eyes refuses the workflow's last editor and takes someone else", async () => {
		mockHolder.fourEyes = true;
		const wf = seedWorkflow({ updatedByUserId: "user_admin" });
		const run = seedWaitingRun(wf.id);
		expect(await call(Decision.POST, req("POST", `/api/alerting/workflows/runs/${run.id}/decision`, { decision: "approve" }), { id: run.id })).toEqual({ status: 403, body: { err: m.AUTOMATION_FOUR_EYES_SELF } });
		as(["*"], "user_second");
		const ok = await call(Decision.POST, req("POST", `/api/alerting/workflows/runs/${run.id}/decision`, { decision: "approve" }), { id: run.id });
		expect(ok.status).toBe(200);
		expect(ok.body.data.status).toBe("succeeded");
		// The remediation acts as the approver; the notify after it as the workflow's last editor.
		expect(calls).toEqual([
			{ type: "contain_agent", actor: "user_second" },
			{ type: "notify", actor: "user_admin" },
		]);
		// No user id leaves the server in a run.
		expect(JSON.stringify(ok.body.data.steps)).not.toContain("user_second");
		expect(mocked(writeAuditEvent)).toHaveBeenCalledWith(expect.objectContaining({ action: "automation.run.approve", targetType: "automation_run" }), expect.objectContaining({ actorId: "user_second" }));
		expect((await call(Decision.POST, req("POST", `/api/alerting/workflows/runs/${run.id}/decision`, { decision: "deny" }), { id: run.id })).status).toBe(409);
	});
});

describe("the alert hook", () => {
	const alert = (over: Record<string, unknown> = {}) => ({
		id: "evt_1",
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		kind: "rasp.attack",
		severity: "critical",
		title: "SQL injection on checkout",
		link: "/agents",
		attributes: { app: "checkout", agentId: "agt_1" },
		...over,
	});

	it("queues one run per workflow and event, waiting for approval once worked", async () => {
		const wf = seedWorkflow();
		seedWorkflow({ databaseConfigId: "cfg_a_staging" });
		await workflowsOnAlert(alert(), "opened");
		await workflowsOnAlert(alert(), "opened");
		expect(db.automationRun.rows).toHaveLength(1);
		expect(db.automationRun.rows[0]).toMatchObject({ workflowId: wf.id, eventKey: "alert:evt_1:opened", status: "queued", databaseConfigId: "cfg_a" });
		expect(JSON.stringify(db.automationRun.rows[0].subject)).not.toContain("agt_1");
		const { processAutomationRuns } = await import("@/lib/automation/runner");
		expect(await processAutomationRuns()).toMatchObject({ worked: 1 });
		expect(db.automationRun.rows[0]).toMatchObject({ status: "waiting_approval", stepIndex: 0 });
		expect(calls).toEqual([]);
	});

	it("ignores an alert of another environment or with no project", async () => {
		seedWorkflow();
		await workflowsOnAlert(alert({ databaseConfigId: "cfg_a_staging" }), "opened");
		await workflowsOnAlert(alert({ projectId: null }), "opened");
		expect(db.automationRun.rows).toHaveLength(0);
	});
});

describe("the webhook step", () => {
	const HOOK_URL = "https://hooks.example.com/shield360";
	const SIGNING = "a-signing-secret-of-enough-length";
	const ctx = (channelId: string): StepContext => ({
		workflow: { id: "wf_1", name: "Hook", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", enabled: true, remediationsPerHour: 3, autoApprovedByUserId: null, updatedByUserId: "user_admin", createdByUserId: "user_admin" },
		run: { id: "run_1", event: "opened", subject: { type: "alert", id: "evt_1", kind: "uptime.down", title: "Down", severity: "critical", service: "checkout", link: "/alerts" }, dryRun: false, depth: 0 },
		step: { type: "webhook", channelId, status: "pending" },
		index: 0,
		actorUserId: "user_admin",
		now: new Date(),
	});

	beforeEach(() => {
		db.alertChannel.rows.find((c: any) => c.id === "chn_hook").secret = encryptChannelSecret({ url: HOOK_URL, signingSecret: SIGNING });
		db.alertEvent.rows.push({ id: "evt_1", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", kind: "uptime.down", severity: "critical", status: "firing", title: "Down", body: null, link: "/alerts", attributes: { host: "db-1" }, firedAt: new Date(), resolvedAt: null, occurrences: 1, value: null });
	});

	it("refuses an address that resolves privately and never retries it", async () => {
		const fetchImpl = jest.fn();
		const actions = stepActions({ fetchImpl: fetchImpl as unknown as typeof fetch, lookup: async () => [{ address: "169.254.169.254" }] });
		const outcome = await actions.webhook(ctx("chn_hook"));
		expect(outcome).toMatchObject({ status: "failed", reason: "send_failed", detail: m.ALERT_DELIVERY_ADDRESS_REFUSED, retry: false });
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(JSON.stringify(outcome)).not.toContain(HOOK_URL);
	});

	it("signs what it sends to a public address, with nothing identifying in it", async () => {
		let sent: { headers: Record<string, string>; body: string } | null = null;
		const fetchImpl = jest.fn(async (_url: string, init: { headers: Record<string, string>; body: string }) => {
			sent = { headers: init.headers, body: init.body };
			return { ok: true, status: 200, headers: { get: () => null }, body: null, text: async () => "ok" };
		});
		const actions = stepActions({ fetchImpl: fetchImpl as unknown as typeof fetch, lookup: async () => [{ address: "93.184.216.34" }] });
		expect(await actions.webhook(ctx("chn_hook"))).toMatchObject({ status: "done" });
		expect(sent).not.toBeNull();
		const { headers, body } = sent!;
		expect(verifyWebhookSignature({ secret: SIGNING, timestamp: headers["X-Shield360-Timestamp"], signature: headers["X-Shield360-Signature"], body })).toBe(true);
		expect(headers["X-Shield360-Delivery"]).toBe("wf_run_1_0");
		expect(body).not.toContain("db-1");
	});

	it("sends only to a webhook channel of the workflow's own organization", async () => {
		const actions = stepActions({ fetchImpl: jest.fn() as unknown as typeof fetch, lookup: async () => [{ address: "93.184.216.34" }] });
		expect(await actions.webhook(ctx("chn_slack"))).toMatchObject({ status: "failed", reason: "channel_not_webhook" });
		expect(await actions.webhook(ctx("chn_other"))).toMatchObject({ status: "failed", reason: "channel_missing" });
	});
});
