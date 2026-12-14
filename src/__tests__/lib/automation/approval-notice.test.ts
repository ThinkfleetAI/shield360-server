/**
 * @jest-environment node
 *
 * SHIELD: automation workflows — approval notices and maintenance windows over
 * an in-memory database. Who is told (the approve permission and the action's
 * own, in the workflow's environment; never an auditor; never the last editor
 * under four-eyes), what they are told (no secret, id or other address), that
 * each approval is announced once however often the job runs, the reminder
 * before expiry, and that a maintenance window holds a run back and keeps a
 * remediation from acting.
 */
const { createAlertsDb, model } = require("../../fixtures/alerts-db");

const mockHolder: { db: any; fourEyes: boolean; principalFor: any } = { db: null, fourEyes: false, principalFor: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	principalForBoundConfig: jest.fn(async (...args: unknown[]) => mockHolder.principalFor(...args)),
}));
jest.mock("@/lib/platform/change-control/settings", () => ({ getChangeControl: jest.fn(async () => ({ requireApproval: mockHolder.fourEyes })) }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { liveApprovalNoticeDeps, renderApprovalEmail, selectApprovers, sendApprovalNotice, type ApprovalCandidate, type ApprovalNoticeDeps } from "@/lib/automation/approval-notice";
import { liveEnqueueDeps, processAutomationRuns } from "@/lib/automation/runner";
import { enqueueWorkflowRuns } from "@/lib/automation/enqueue";
import { advanceRun, type EngineDeps, type StepActions } from "@/lib/automation/engine";
import { writeAuditEvent } from "@/lib/audit/record";
import getMessage from "@/constants/messages";

const m = getMessage();
let db: any;

// ------------------------------------------------------------------ who

const cand = (userId: string, permissions: string[] | null, over: Partial<ApprovalCandidate> = {}): ApprovalCandidate => ({
	userId,
	email: `${userId}@a.example`,
	permissions: permissions ? new Set(permissions) : null,
	auditor: false,
	...over,
});

describe("selectApprovers", () => {
	const people = [
		cand("both", ["automation.approve", "agent_authorization.manage"]),
		cand("approve_only", ["automation.approve"]),
		cand("action_only", ["agent_authorization.manage"]),
		cand("owner", ["*"]),
		cand("no_access", null),
		cand("auditor", ["*"], { auditor: true }),
		cand("edge", ["automation.approve", "collector.manage"]),
	];

	it("takes only those with the approve permission and the action's own", () => {
		expect(selectApprovers(people, { stepType: "contain_agent", editorUserId: null, fourEyes: false }).map((r) => r.userId)).toEqual(["both", "owner"]);
		expect(selectApprovers(people, { stepType: "edge_block", editorUserId: null, fourEyes: false }).map((r) => r.userId)).toEqual(["owner", "edge"]);
	});

	it("never an auditor, someone without access to the environment, or a step that needs no approval", () => {
		const ids = selectApprovers(people, { stepType: "contain_agent", editorUserId: null, fourEyes: false }).map((r) => r.userId);
		expect(ids).not.toContain("auditor");
		expect(ids).not.toContain("no_access");
		expect(selectApprovers(people, { stepType: "notify", editorUserId: null, fourEyes: false })).toEqual([]);
	});

	it("leaves out the last editor under four-eyes only", () => {
		expect(selectApprovers(people, { stepType: "contain_agent", editorUserId: "owner", fourEyes: true }).map((r) => r.userId)).toEqual(["both"]);
		expect(selectApprovers(people, { stepType: "contain_agent", editorUserId: "owner", fourEyes: false }).map((r) => r.userId)).toEqual(["both", "owner"]);
	});

	it("emails one address once, skips a malformed one, and caps the list", () => {
		const many = [cand("a", ["*"], { email: "Same@a.example" }), cand("b", ["*"], { email: "same@a.example" }), cand("c", ["*"], { email: "not an address" })];
		expect(selectApprovers(many, { stepType: "edge_block", editorUserId: null, fourEyes: false }).map((r) => r.userId)).toEqual(["a"]);
		const crowd = Array.from({ length: 40 }, (_, i) => cand(`u${i}`, ["*"]));
		expect(selectApprovers(crowd, { stepType: "edge_block", editorUserId: null, fourEyes: false })).toHaveLength(25);
	});
});

describe("renderApprovalEmail", () => {
	it("says the workflow, step, trigger, place, expiry and link, and nothing about anyone", () => {
		const mail = renderApprovalEmail({
			kind: "request",
			runId: "run_1",
			workflowName: "Contain <attacks>",
			stepNumber: 2,
			stepType: "contain_agent",
			event: "opened",
			subject: { type: "alert", title: "SQL injection on checkout", severity: "critical" },
			projectName: "Shop",
			environmentName: "Production",
			expiresAt: new Date("2026-11-11T12:00:00Z"),
			link: "https://app.example/alerts/workflows?run=run_1",
		});
		expect(mail.subject).toBe(m.AUTOMATION_NOTICE_SUBJECT("Contain <attacks>", m.AUTOMATION_STEP_LABELS.contain_agent));
		expect(mail.text).toContain(m.AUTOMATION_NOTICE_WAITING("Contain <attacks>", 2, m.AUTOMATION_STEP_LABELS.contain_agent));
		expect(mail.text).toContain("SQL injection on checkout");
		expect(mail.text).toContain("Shop / Production");
		expect(mail.text).toContain("2026-11-11 12:00 UTC");
		expect(mail.text).toContain("https://app.example/alerts/workflows?run=run_1");
		// Names from people are escaped in the HTML.
		expect(mail.html).toContain("Contain &lt;attacks&gt;");
		expect(mail.html).not.toContain("<attacks>");
	});
});

// ------------------------------------------------------- over a database

function noticeDeps(over: Partial<ApprovalNoticeDeps> = {}) {
	const emails: { to: string; subject: string; text: string }[] = [];
	const channels: { id: string; title: string; body: string }[] = [];
	const deps: ApprovalNoticeDeps = {
		candidates: liveApprovalNoticeDeps.candidates,
		fourEyes: liveApprovalNoticeDeps.fourEyes,
		sendEmail: async (to, mail) => {
			emails.push({ to, subject: mail.subject, text: mail.text });
			return true;
		},
		sendChannel: async (channel, message) => {
			channels.push({ id: channel.id, title: message.title, body: message.body || "" });
			return true;
		},
		appBaseUrl: () => "https://app.example",
		now: () => new Date(),
		...over,
	};
	return { deps, emails, channels };
}

function seedWorkflow(over: Record<string, unknown> = {}) {
	const row = {
		id: `wf_${db.automationWorkflow.rows.length + 1}`,
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Contain attacks",
		description: "",
		enabled: true,
		dryRun: false,
		trigger: { type: "security", events: ["opened"], kinds: [] },
		conditions: { minSeverity: "info", services: [], environments: [], labels: [] },
		steps: [{ type: "notify", channelId: "chn_slack" }, { type: "contain_agent", auto: false, dryRun: false }],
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

function seedRun(workflowId: string, over: Record<string, unknown> = {}) {
	const row = {
		id: `run_${db.automationRun.rows.length + 1}`,
		workflowId,
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		eventKey: `alert:evt_${db.automationRun.rows.length + 1}:opened`,
		event: "opened",
		subject: { type: "alert", id: "evt_1", kind: "rasp.attack", title: "SQL injection on checkout", severity: "critical", service: "checkout", link: "/alerts" },
		status: "waiting_approval",
		dryRun: false,
		steps: [
			{ type: "notify", channelId: "chn_slack", status: "done" },
			{ type: "contain_agent", auto: false, dryRun: false, status: "waiting_approval" },
		],
		stepIndex: 1,
		attempts: 0,
		nextAttemptAt: null,
		lockedUntil: null,
		approvalRequestedAt: new Date(),
		approvalNoticeAt: null,
		approvalReminderAt: null,
		maintenanceWindowId: null,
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

const GRANTS: Record<string, string[] | "auditor" | null> = {
	user_editor: ["*"],
	user_approver: ["automation.read", "automation.approve", "agent_authorization.manage"],
	user_viewer: ["automation.read"],
	user_auditor: "auditor",
	user_elsewhere: null,
};

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createAlertsDb();
	db.automationWorkflow = model("automationWorkflow", { prefix: "wf", defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
	db.automationRun = model("automationRun", {
		prefix: "run",
		unique: [["workflowId", "eventKey"]],
		defaults: () => ({ stepIndex: 0, attempts: 0, nextAttemptAt: null, lockedUntil: null, approvalRequestedAt: null, approvalNoticeAt: null, approvalReminderAt: null, maintenanceWindowId: null, finishedAt: null, createdAt: new Date(), updatedAt: new Date() }),
		relations: { workflow: (row: any) => db.automationWorkflow.rows.find((w: any) => w.id === row.workflowId) },
	});
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "Shop" }, { id: "proj_b", organisationId: "org_b", name: "Theirs" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", name: "Production" });
	for (const id of Object.keys(GRANTS)) {
		db.user.rows.push({ id, email: `${id}@a.example` });
		db.organisationUser.rows.push({ id: `ou_${id}`, organisationId: "org_a", userId: id, role: "member", roleId: null, createdAt: new Date() });
	}
	// Someone of another organisation is never asked.
	db.user.rows.push({ id: "user_other_org", email: "them@b.example" });
	db.organisationUser.rows.push({ id: "ou_other", organisationId: "org_b", userId: "user_other_org", role: "owner", roleId: null, createdAt: new Date() });
	db.alertChannel.rows.push(
		{ id: "chn_slack", organisationId: "org_a", name: "#ops", type: "slack", enabled: true, config: {}, secret: null },
		{ id: "chn_pager", organisationId: "org_a", name: "Pager", type: "pagerduty", enabled: true, config: {}, secret: null }
	);
	mockHolder.fourEyes = false;
	mockHolder.principalFor = async (_kind: string, userId: string) => {
		const g = GRANTS[userId];
		if (!g) return null;
		if (g === "auditor") return { kind: "user", userId, organisationId: "org_a", roleKey: "auditor", permissions: new Set(["*"]), auditor: { expiresAt: null } };
		return { kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(g) };
	};
});

describe("sendApprovalNotice", () => {
	it("emails each person who may approve, one by one, and posts to the run's channel", async () => {
		const wf = seedWorkflow();
		const run = seedRun(wf.id);
		const { deps, emails, channels } = noticeDeps();
		expect(await sendApprovalNotice(run.id, "request", deps)).toEqual({ sent: true, emailed: 2, channel: true });
		expect(emails.map((e) => e.to).sort()).toEqual(["user_approver@a.example", "user_editor@a.example"]);
		expect(emails[0].text).toContain("https://app.example/alerts/workflows?run=" + run.id);
		expect(emails[0].text).toContain("Shop / Production");
		expect(channels).toEqual([expect.objectContaining({ id: "chn_slack" })]);
		// Nobody's id or address is in what was sent, nor in the audit record.
		const everything = JSON.stringify({ emails: emails.map((e) => e.text), channels });
		for (const id of Object.keys(GRANTS)) expect(everything).not.toContain(id);
		const audit = mocked(writeAuditEvent).mock.calls.find((c) => c[0].action === "automation.run.approval_notice");
		expect(audit?.[0].metadata).toEqual({ projectId: "proj_a", workflowId: wf.id, step: 2, approvers: 2, emailed: 2, channel: true });
	});

	it("is sent once per approval however often it is asked for", async () => {
		const wf = seedWorkflow();
		const run = seedRun(wf.id);
		const { deps, emails } = noticeDeps();
		await sendApprovalNotice(run.id, "request", deps);
		await sendApprovalNotice(run.id, "request", deps);
		await Promise.all([sendApprovalNotice(run.id, "request", deps), sendApprovalNotice(run.id, "request", deps)]);
		expect(emails).toHaveLength(2);
	});

	it("under four-eyes does not ask the workflow's last editor", async () => {
		mockHolder.fourEyes = true;
		const wf = seedWorkflow({ updatedByUserId: "user_editor" });
		const run = seedRun(wf.id);
		const { deps, emails } = noticeDeps();
		await sendApprovalNotice(run.id, "request", deps);
		expect(emails.map((e) => e.to)).toEqual(["user_approver@a.example"]);
	});

	it("never posts to a pager or webhook channel, and sends nothing for a run that is not waiting", async () => {
		const wf = seedWorkflow();
		const run = seedRun(wf.id, { steps: [{ type: "notify", channelId: "chn_pager", status: "done" }, { type: "edge_block", status: "waiting_approval" }] });
		const { deps, channels } = noticeDeps();
		expect((await sendApprovalNotice(run.id, "request", deps)).channel).toBe(false);
		expect(channels).toEqual([]);
		const done = seedRun(wf.id, { status: "succeeded" });
		const other = noticeDeps();
		expect(await sendApprovalNotice(done.id, "request", other.deps)).toEqual({ sent: false, emailed: 0, channel: false });
		expect(other.emails).toEqual([]);
	});

	it("reminds once, and only after the first notice", async () => {
		const wf = seedWorkflow();
		const run = seedRun(wf.id);
		const { deps, emails } = noticeDeps();
		expect((await sendApprovalNotice(run.id, "reminder", deps)).sent).toBe(false);
		await sendApprovalNotice(run.id, "request", deps);
		await sendApprovalNotice(run.id, "reminder", deps);
		await sendApprovalNotice(run.id, "reminder", deps);
		expect(emails.filter((e) => e.subject.startsWith("Reminder"))).toHaveLength(2);
		expect(emails).toHaveLength(4);
	});
});

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

function engineDeps(over: Partial<EngineDeps> = {}) {
	const calls: string[] = [];
	const act = (type: string) => async () => {
		calls.push(type);
		return { status: "done" as const };
	};
	const deps: EngineDeps = {
		actions: Object.fromEntries(["notify", "webhook", "open_incident", "investigate", "contain_agent", "edge_block"].map((t) => [t, act(t)])) as unknown as StepActions,
		fourEyes: async () => false,
		mayRemediate: async () => true,
		takeRemediationSlot: async () => true,
		now: () => new Date(),
		...over,
	};
	return { deps, calls };
}

describe("the job", () => {
	it("announces a run that starts waiting once, and again for its next approval", async () => {
		const wf = seedWorkflow({ steps: [{ type: "contain_agent" }, { type: "edge_block" }] });
		seedRun(wf.id, { status: "queued", stepIndex: 0, approvalRequestedAt: null, steps: [{ type: "contain_agent", status: "pending" }, { type: "edge_block", status: "pending" }] });
		const { deps } = engineDeps();
		const notices = noticeDeps();
		await processAutomationRuns({ deps, notices: notices.deps });
		await processAutomationRuns({ deps, notices: notices.deps });
		expect(db.automationRun.rows[0]).toMatchObject({ status: "waiting_approval", stepIndex: 0 });
		expect(notices.emails).toHaveLength(2);

		// Approved: the next remediation waits, and is announced afresh.
		const { decideStep } = await import("@/lib/automation/engine");
		const { saveRunState, stateOf } = await import("@/lib/automation/runner");
		const row = db.automationRun.rows[0];
		await saveRunState(row.id, "waiting_approval", decideStep(stateOf(row), "approve", { userId: "user_approver" }, "", new Date())!);
		await processAutomationRuns({ deps, notices: notices.deps });
		expect(db.automationRun.rows[0]).toMatchObject({ status: "waiting_approval", stepIndex: 1 });
		// Blocking at Edge needs collector.manage, which only the editor holds.
		expect(notices.emails.slice(2).map((e) => e.to)).toEqual(["user_editor@a.example"]);
		expect(notices.emails[2].text).toContain(m.AUTOMATION_STEP_LABELS.edge_block);
	});

	it("sends a notice the immediate send missed, and the reminder shortly before expiry", async () => {
		const wf = seedWorkflow();
		const missed = seedRun(wf.id);
		const nearly = seedRun(wf.id, { approvalRequestedAt: new Date(Date.now() - 23 * 3_600_000), approvalNoticeAt: new Date(Date.now() - 23 * 3_600_000) });
		seedRun(wf.id, { approvalRequestedAt: new Date(Date.now() - 3_600_000), approvalNoticeAt: new Date() });
		const { deps } = engineDeps();
		const notices = noticeDeps();
		expect((await processAutomationRuns({ deps, notices: notices.deps })).notices).toBe(2);
		expect(notices.emails.filter((e) => !e.subject.startsWith("Reminder"))).toHaveLength(2);
		expect(notices.emails.filter((e) => e.subject.startsWith("Reminder"))).toHaveLength(2);
		expect(db.automationRun.rows.find((r: any) => r.id === missed.id).approvalNoticeAt).toBeInstanceOf(Date);
		expect(db.automationRun.rows.find((r: any) => r.id === nearly.id).approvalReminderAt).toBeInstanceOf(Date);
		expect((await processAutomationRuns({ deps, notices: notices.deps })).notices).toBe(0);
	});
});

// ------------------------------------------------------ maintenance windows

describe("maintenance windows", () => {
	const window = (over: Record<string, unknown> = {}) =>
		db.alertMaintenanceWindow.rows.push({
			id: `mw_${db.alertMaintenanceWindow.rows.length + 1}`,
			organisationId: "org_a",
			projectId: "proj_a",
			name: "Database upgrade",
			reason: "CHG-1",
			enabled: true,
			schedule: "once",
			startsAt: new Date(Date.now() - 3_600_000),
			endsAt: new Date(Date.now() + 3_600_000),
			weekdays: [],
			startTime: null,
			endTime: null,
			timeZone: "UTC",
			scope: "project",
			ruleIds: [],
			kinds: [],
			notifyCritical: false,
			...over,
		});

	const ev = (over: Record<string, unknown> = {}) => ({
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		event: "opened" as const,
		subject: { type: "alert" as const, id: "evt_1", kind: "rasp.attack", title: "SQL injection", severity: "warning" as const, service: "checkout", link: "/alerts" },
		attributes: {},
		...over,
	});

	const enqueueWf = (over: Record<string, unknown> = {}) => {
		const wf = seedWorkflow(over);
		return wf;
	};

	it("records a run triggered inside a window as held, says why, and runs nothing", async () => {
		window();
		enqueueWf();
		const summary = await enqueueWorkflowRuns(ev(), null, liveEnqueueDeps, new Date());
		expect(summary).toMatchObject({ queued: 0, held: 1 });
		const run = db.automationRun.rows[0];
		expect(run).toMatchObject({ status: "cancelled", maintenanceWindowId: "mw_1" });
		expect(run.finishedAt).toBeInstanceOf(Date);
		expect(run.steps.map((s: any) => [s.status, s.reason, s.detail])).toEqual([
			["skipped", "maintenance_window", m.AUTOMATION_DETAIL_MAINTENANCE("Database upgrade")],
			["skipped", "maintenance_window", m.AUTOMATION_DETAIL_MAINTENANCE("Database upgrade")],
		]);
		// The job leaves it alone.
		const { deps, calls } = engineDeps();
		expect((await processAutomationRuns({ deps, notices: noticeDeps().deps })).worked).toBe(0);
		expect(calls).toEqual([]);
	});

	it("runs as usual outside a window, or one that covers other kinds, another project or lets critical through", async () => {
		window({ scope: "kinds", kinds: ["uptime.down"] });
		window({ projectId: "proj_b", organisationId: "org_b" });
		window({ notifyCritical: true });
		window({ startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000) });
		enqueueWf();
		const summary = await enqueueWorkflowRuns(ev({ subject: { ...ev().subject, severity: "critical" } }), null, liveEnqueueDeps, new Date());
		expect(summary).toMatchObject({ queued: 1, held: 0 });
		expect(db.automationRun.rows[0]).toMatchObject({ status: "queued", maintenanceWindowId: null });
	});

	it("covers a run by the alert's rule, and held runs never use up the workflow's hourly cap", async () => {
		window({ scope: "rules", ruleIds: ["rule_1"] });
		enqueueWf({ maxRunsPerHour: 2 });
		for (let i = 0; i < 4; i++) await enqueueWorkflowRuns(ev({ ruleId: "rule_1", subject: { ...ev().subject, id: `evt_h${i}` } }), null, liveEnqueueDeps, new Date());
		expect(db.automationRun.rows.filter((r: any) => r.maintenanceWindowId)).toHaveLength(2);
		const after = await enqueueWorkflowRuns(ev({ ruleId: "rule_2", subject: { ...ev().subject, id: "evt_free" } }), null, liveEnqueueDeps, new Date());
		expect(after).toMatchObject({ queued: 1 });
	});

	it("never lets a remediation act inside a window, approved or not", async () => {
		const wf = { id: "wf_1", name: "Contain", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", enabled: true, remediationsPerHour: 3, autoApprovedByUserId: null, updatedByUserId: "user_editor", createdByUserId: "user_editor" };
		const run = { id: "run_1", event: "opened", subject: ev().subject, dryRun: false, depth: 0 };
		const { deps, calls } = engineDeps({ maintenanceWindow: async () => ({ id: "mw_1", name: "Database upgrade" }) });
		const next = await advanceRun(
			run,
			wf,
			{
				status: "running",
				steps: [
					{ type: "contain_agent", status: "approved", decidedByUserId: "user_approver" },
					{ type: "edge_block", status: "pending" },
					{ type: "notify", channelId: "chn_slack", status: "pending" },
				],
				stepIndex: 0,
				attempts: 0,
				nextAttemptAt: null,
				approvalRequestedAt: null,
				finishedAt: null,
			},
			deps
		);
		expect(next.status).toBe("succeeded");
		expect(next.steps.map((s) => [s.status, s.reason])).toEqual([
			["skipped", "maintenance_window"],
			["skipped", "maintenance_window"],
			["done", undefined],
		]);
		// The approval stays on the record.
		expect(next.steps[0].decidedByUserId).toBe("user_approver");
		expect(calls).toEqual(["notify"]);
	});
});
