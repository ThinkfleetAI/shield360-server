/**
 * @jest-environment node
 *
 * The Alerts API: who may read and change what, that every read and write is
 * held to the caller's organisation (and project, for rules and the inbox),
 * that malformed bodies are refused, that channel secrets never come back,
 * that changes reach the audit log, and that the jobs answer only the cron.
 */
const { createAlertsDb } = require("../../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/alerts/rules/evaluate", () => ({ runRuleEvaluation: jest.fn(async () => ({ considered: 0, evaluated: 0, outcomes: {} })) }));
jest.mock("@/lib/alerts/delivery", () => ({
	...jest.requireActual("@/lib/alerts/delivery"),
	processDeliveries: jest.fn(async () => ({ claimed: 0, sent: 0, retried: 0, failed: 0, skipped: 0 })),
}));
jest.mock("@/lib/alerts/channels/send", () => ({ sendToChannel: jest.fn(async () => ({ ok: true })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: Copilot integration — the retention job also ages out gateway approvals and OAuth tokens.
jest.mock("@/lib/platform/agent-gateway/retention", () => ({
	runAgentGatewayRetention: jest.fn(async () => ({ approvalSummariesCleared: 0, oauthTokensDeleted: 0 })),
}));
// SHIELD: agent data gateway — and data gateway access records past their horizon.
jest.mock("@/lib/platform/data-gateway/retention", () => ({
	purgeDataAccessRecords: jest.fn(async () => ({ dataAccessRecordsDeleted: 2, dataAccessRecordsHeld: 1, dataAccessPurgeFailed: 0, dataAccessCutoff: "2025-10-14T00:00:00.000Z" })),
}));
// SHIELD: and sends assessment retake reminders and purges old assessment leads.
jest.mock("@/lib/platform/assessment/leads", () => ({
	runAssessmentLeadRetention: jest.fn(async () => ({ assessmentRemindersSent: 0, assessmentLeadsDeleted: 0 })),
}));

import { purgeDataAccessRecords } from "@/lib/platform/data-gateway/retention";
import * as Events from "@/app/api/alerting/events/route";
import * as Acknowledge from "@/app/api/alerting/events/[id]/acknowledge/route";
import * as Rules from "@/app/api/alerting/rules/route";
import * as Rule from "@/app/api/alerting/rules/[id]/route";
import * as Channels from "@/app/api/alerting/channels/route";
import * as Channel from "@/app/api/alerting/channels/[id]/route";
import * as ChannelTest from "@/app/api/alerting/channels/[id]/test/route";
import * as Meta from "@/app/api/alerting/meta/route";
import * as Evaluate from "@/app/api/alerting/cron/evaluate/route";
import * as Deliver from "@/app/api/alerting/cron/deliver/route";
import * as Retention from "@/app/api/alerting/cron/retention/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { runRuleEvaluation } from "@/lib/alerts/rules/evaluate";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

const SLACK_URL = ["https://hooks.slack.com/services", "T0000", "B0000", "abcdefghijklmnopqrstuvwx"].join("/");
const SIGNING = "whsec-" + "q".repeat(32);
process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "test-only-encryption-key-for-alerts";

let db: any;

function as(permissions: string[], organisationId: string | null = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: "user_admin",
		organisationId: organisationId ?? undefined,
		roleKey: "custom",
		permissions: new Set(permissions),
	});
}

const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;

function req(method: string, path: string, body?: unknown, raw?: string, headers: Record<string, string> = {}) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
		json: async () => JSON.parse(text),
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push(
		{ id: "proj_a", organisationId: "org_a", name: "A" },
		{ id: "proj_a2", organisationId: "org_a", name: "A2" },
		{ id: "proj_b", organisationId: "org_b", name: "B" }
	);
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a2", projectId: "proj_a2" }, { id: "cfg_b", projectId: "proj_b" });
	db.user.rows.push({ id: "user_admin", email: "admin@a.example" });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("permissions", () => {
	it("refuses callers who are not signed in or have no organization", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await call(Events.GET, req("GET", "/api/alerting/events"))).status).toBe(401);
		as(["alerts.read"], null);
		expect((await call(Events.GET, req("GET", "/api/alerting/events"))).status).toBe(403);
	});

	it("refuses a role without alerts.read everything, and says which permission", async () => {
		as(["metrics.read"]);
		for (const [handler, request] of [
			[Events.GET, req("GET", "/api/alerting/events")],
			[Rules.GET, req("GET", "/api/alerting/rules")],
			[Channels.GET, req("GET", "/api/alerting/channels")],
			[Meta.GET, req("GET", "/api/alerting/meta")],
		] as const) {
			const { status, body } = await call(handler, request);
			expect(status).toBe(403);
			expect(body.err).toMatch(/view alerts/);
		}
	});

	it("lets alerts.read read but not change anything", async () => {
		as(["alerts.read"]);
		expect((await call(Events.GET, req("GET", "/api/alerting/events"))).status).toBe(200);
		expect((await call(Rules.GET, req("GET", "/api/alerting/rules"))).status).toBe(200);
		expect((await call(Channels.GET, req("GET", "/api/alerting/channels"))).status).toBe(200);
		const meta = await call(Meta.GET, req("GET", "/api/alerting/meta"));
		expect(meta.body.data.canManage).toBe(false);
		const refused = [
			await call(Rules.POST, req("POST", "/api/alerting/rules", { name: "R", type: "spend_over" })),
			await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "S", type: "slack", url: SLACK_URL })),
			await call(Rule.PATCH, req("PATCH", "/api/alerting/rules/x", { name: "R" }), { id: "x" }),
			await call(Rule.DELETE, req("DELETE", "/api/alerting/rules/x"), { id: "x" }),
			await call(Channel.PATCH, req("PATCH", "/api/alerting/channels/x", { name: "S" }), { id: "x" }),
			await call(Channel.DELETE, req("DELETE", "/api/alerting/channels/x"), { id: "x" }),
			await call(ChannelTest.POST, req("POST", "/api/alerting/channels/x/test", {}), { id: "x" }),
			await call(Acknowledge.POST, req("POST", "/api/alerting/events/x/acknowledge", {}), { id: "x" }),
		];
		expect(refused.map((r) => r.status)).toEqual(Array(refused.length).fill(403));
		expect(db.alertRule.rows).toHaveLength(0);
		expect(db.alertChannel.rows).toHaveLength(0);
	});

	it("gives the shipped roles what the catalog says: everyone reads, administrators manage", () => {
		for (const key of ["compliance", "analyst", "member", "viewer"]) {
			expect([key, role(key).includes("alerts.read"), role(key).includes("alerts.manage")]).toEqual([key, true, false]);
		}
		expect(role("admin")).toEqual(expect.arrayContaining(["alerts.read", "alerts.manage"]));
		expect(role("owner")).toEqual(["*"]);
	});

	it("refuses a data source that is not in the caller's organization", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		const { status } = await call(Rules.GET, req("GET", "/api/alerting/rules"));
		expect(status).toBe(403);
		mocked(resolveCollectorTenant).mockResolvedValue(["No database configuration is selected.", null]);
		expect((await call(Rules.GET, req("GET", "/api/alerting/rules"))).status).toBe(403);
	});
});

describe("malformed input", () => {
	it("answers 400 to a body that is not JSON", async () => {
		db.alertRule.rows.push({ id: "rul_1", organisationId: "org_a", projectId: "proj_a", name: "R", type: "spend_over", params: {}, channelIds: [], enabled: true, severity: "warning", cooldownMinutes: 60 });
		db.alertChannel.rows.push({ id: "chn_1", organisationId: "org_a", name: "S", type: "slack", enabled: true, config: {} });
		for (const [handler, request, params] of [
			[Rules.POST, req("POST", "/api/alerting/rules", undefined, "{not json"), undefined],
			[Channels.POST, req("POST", "/api/alerting/channels", undefined, "nope"), undefined],
			[Rule.PATCH, req("PATCH", "/api/alerting/rules/rul_1", undefined, "{"), { id: "rul_1" }],
			[Channel.PATCH, req("PATCH", "/api/alerting/channels/chn_1", undefined, ""), { id: "chn_1" }],
		] as const) {
			const { status, body } = await call(handler, request, params);
			expect(status).toBe(400);
			expect(body.err).toBe("The request body is not valid JSON.");
		}
	});

	it("answers 400 to a body that is JSON but not a valid rule or channel", async () => {
		expect((await call(Rules.POST, req("POST", "/api/alerting/rules", ["array"]))).status).toBe(400);
		expect((await call(Rules.POST, req("POST", "/api/alerting/rules", { name: "R", type: "spend_over", params: { amount: "lots" } }))).status).toBe(400);
		expect((await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "S", type: "fax" }))).status).toBe(400);
		expect((await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "W", type: "webhook", url: "https://169.254.169.254/x", signingSecret: SIGNING }))).status).toBe(400);
		expect((await call(Events.GET, req("GET", "/api/alerting/events?status=everything"))).status).toBe(400);
		expect(db.alertRule.rows).toHaveLength(0);
		expect(db.alertChannel.rows).toHaveLength(0);
	});
});

describe("channels", () => {
	it("stores the secret encrypted and returns only a masked hint", async () => {
		const created = await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "Ops", type: "slack", url: SLACK_URL }));
		expect(created.status).toBe(201);
		expect(created.body.data).toMatchObject({ name: "Ops", type: "slack", hasSecret: true, secretHint: "hooks.slack.com/…" });
		const listed = await call(Channels.GET, req("GET", "/api/alerting/channels"));
		for (const payload of [created.body, listed.body]) {
			const json = JSON.stringify(payload);
			expect(json).not.toContain("abcdefghijklmnopqrstuvwx");
			expect(json).not.toContain("enc:v1:");
			expect(json).not.toMatch(/"secret"/);
		}
		const row = db.alertChannel.rows[0];
		expect(row.secret.startsWith("enc:v1:")).toBe(true);
		expect(row.organisationId).toBe("org_a");
	});

	it("keeps the stored secret when an update leaves it out", async () => {
		const created = await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "Hook", type: "webhook", url: "https://receiver.example.com/x", signingSecret: SIGNING }));
		const before = db.alertChannel.rows[0].secret;
		const renamed = await call(Channel.PATCH, req("PATCH", `/api/alerting/channels/${created.body.data.id}`, { name: "Renamed", enabled: false }), { id: created.body.data.id });
		expect(renamed.status).toBe(200);
		expect(renamed.body.data).toMatchObject({ name: "Renamed", enabled: false, hasSecret: true });
		expect(db.alertChannel.rows[0].secret).toBe(before);
	});

	it("sends a test and records the result", async () => {
		const created = await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "Ops", type: "slack", url: SLACK_URL }));
		const tested = await call(ChannelTest.POST, req("POST", `/api/alerting/channels/${created.body.data.id}/test`, {}), { id: created.body.data.id });
		expect(tested.status).toBe(200);
		expect(tested.body.data).toMatchObject({ ok: true, lastTestOk: true });
		expect(JSON.stringify(tested.body)).not.toContain("abcdefghijklmnopqrstuvwx");
	});

	it("cannot see, change, test or delete another organization's channel", async () => {
		db.alertChannel.rows.push({ id: "chn_b", organisationId: "org_b", name: "Theirs", type: "slack", enabled: true, config: {}, secret: null, createdAt: new Date(), updatedAt: new Date() });
		expect((await call(Channels.GET, req("GET", "/api/alerting/channels"))).body.data).toEqual([]);
		expect((await call(Channel.PATCH, req("PATCH", "/api/alerting/channels/chn_b", { name: "Mine now" }), { id: "chn_b" })).status).toBe(404);
		expect((await call(ChannelTest.POST, req("POST", "/api/alerting/channels/chn_b/test", {}), { id: "chn_b" })).status).toBe(404);
		expect((await call(Channel.DELETE, req("DELETE", "/api/alerting/channels/chn_b"), { id: "chn_b" })).status).toBe(404);
		expect(db.alertChannel.rows[0]).toMatchObject({ id: "chn_b", name: "Theirs" });
	});

	it("removes a deleted channel from the rules that named it", async () => {
		const created = await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "Ops", type: "slack", url: SLACK_URL }));
		const id = created.body.data.id;
		await call(Rules.POST, req("POST", "/api/alerting/rules", { name: "R", type: "spend_over", channelIds: [id] }));
		expect((await call(Channel.DELETE, req("DELETE", `/api/alerting/channels/${id}`), { id })).status).toBe(200);
		expect(db.alertRule.rows[0].channelIds).toEqual([]);
	});
});

describe("rules", () => {
	it("creates a rule in the caller's project and config, whatever the body says", async () => {
		const { status, body } = await call(
			Rules.POST,
			req("POST", "/api/alerting/rules", { name: "Spend", type: "spend_over", params: { amount: 500 }, projectId: "proj_b", databaseConfigId: "cfg_b", organisationId: "org_b" })
		);
		expect(status).toBe(201);
		expect(body.data).toMatchObject({ name: "Spend", type: "spend_over", params: { amount: 500, windowHours: 24 }, enabled: true });
		expect(db.alertRule.rows[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", createdByUserId: "user_admin" });
	});

	it("refuses a channel from another organization", async () => {
		db.alertChannel.rows.push({ id: "chn_b", organisationId: "org_b", name: "Theirs", type: "slack", enabled: true, config: {} });
		const { status, body } = await call(Rules.POST, req("POST", "/api/alerting/rules", { name: "R", type: "spend_over", channelIds: ["chn_b"] }));
		expect(status).toBe(400);
		expect(body.err).toMatch(/does not exist in this organization/);
	});

	it("lists, changes and deletes only the current project's rules", async () => {
		db.alertRule.rows.push(
			{ id: "rul_other_project", organisationId: "org_a", projectId: "proj_a2", name: "Other project", type: "spend_over", params: {}, channelIds: [], enabled: true, severity: "warning", cooldownMinutes: 60, createdAt: new Date(), updatedAt: new Date() },
			{ id: "rul_other_org", organisationId: "org_b", projectId: "proj_b", name: "Other org", type: "spend_over", params: {}, channelIds: [], enabled: true, severity: "warning", cooldownMinutes: 60, createdAt: new Date(), updatedAt: new Date() }
		);
		expect((await call(Rules.GET, req("GET", "/api/alerting/rules"))).body.data).toEqual([]);
		for (const id of ["rul_other_project", "rul_other_org"]) {
			expect((await call(Rule.PATCH, req("PATCH", `/api/alerting/rules/${id}`, { enabled: false }), { id })).status).toBe(404);
			expect((await call(Rule.DELETE, req("DELETE", `/api/alerting/rules/${id}`), { id })).status).toBe(404);
		}
		expect(db.alertRule.rows.every((r: any) => r.enabled)).toBe(true);
	});

	it("closes a rule's open alert when it is turned off", async () => {
		const created = await call(Rules.POST, req("POST", "/api/alerting/rules", { name: "R", type: "spend_over" }));
		const id = created.body.data.id;
		db.alertEvent.rows.push({ id: "evt_open", organisationId: "org_a", projectId: "proj_a", ruleId: id, status: "firing", openKey: `rule:${id}` });
		const { status, body } = await call(Rule.PATCH, req("PATCH", `/api/alerting/rules/${id}`, { enabled: false }), { id });
		expect(status).toBe(200);
		expect(body.data).toMatchObject({ enabled: false, firing: false });
		expect(db.alertEvent.rows[0]).toMatchObject({ status: "resolved", openKey: null });
	});

	it("writes each change to the audit log, with no secret in it", async () => {
		await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "Ops", type: "slack", url: SLACK_URL }));
		await call(Rules.POST, req("POST", "/api/alerting/rules", { name: "R", type: "spend_over" }));
		const records = mocked(writeAuditEvent).mock.calls.map(([record]) => record);
		expect(records.map((r: any) => [r.action, r.outcome])).toEqual([
			["alerting.channels.create", "success"],
			["alerting.rules.create", "success"],
		]);
		expect(JSON.stringify(mocked(writeAuditEvent).mock.calls)).not.toContain("abcdefghijklmnopqrstuvwx");
	});
});

describe("the inbox", () => {
	const alert = (over: Record<string, unknown>) => ({
		kind: "custom",
		severity: "warning",
		title: "t",
		status: "firing",
		occurrences: 1,
		attributes: {},
		firedAt: new Date("2026-09-27T10:00:00Z"),
		lastSeenAt: new Date("2026-09-27T10:00:00Z"),
		acknowledgedAt: null,
		projectId: null,
		...over,
	});

	beforeEach(() => {
		db.alertEvent.rows.push(
			alert({ id: "mine", organisationId: "org_a", projectId: "proj_a" }),
			alert({ id: "org_wide", organisationId: "org_a", projectId: null }),
			alert({ id: "other_project", organisationId: "org_a", projectId: "proj_a2" }),
			alert({ id: "other_org", organisationId: "org_b", projectId: "proj_b" })
		);
	});

	it("shows this project's alerts and the organization-wide ones, never another organization's", async () => {
		const { body } = await call(Events.GET, req("GET", "/api/alerting/events?status=all"));
		expect(body.data.items.map((a: any) => a.id).sort()).toEqual(["mine", "org_wide"]);
		expect(body.data.counts).toEqual({ open: 2, acknowledged: 0 });
	});

	it("acknowledges an alert and records who did", async () => {
		const { status, body } = await call(Acknowledge.POST, req("POST", "/api/alerting/events/mine/acknowledge", {}), { id: "mine" });
		expect(status).toBe(200);
		expect(body.data).toMatchObject({ id: "mine", acknowledgedByEmail: "admin@a.example" });
		expect(db.alertEvent.rows.find((r: any) => r.id === "mine")).toMatchObject({ acknowledgedByUserId: "user_admin" });
		const open = await call(Events.GET, req("GET", "/api/alerting/events?status=open"));
		expect(open.body.data.items.map((a: any) => a.id)).toEqual(["org_wide"]);
	});

	it("cannot acknowledge another organization's or another project's alert", async () => {
		for (const id of ["other_org", "other_project", "no-such-id", "../x"]) {
			expect([id, (await call(Acknowledge.POST, req("POST", `/api/alerting/events/${id}/acknowledge`, {}), { id })).status]).toEqual([id, 404]);
		}
		expect(db.alertEvent.rows.every((r: any) => !r.acknowledgedAt)).toBe(true);
	});
});

describe("the jobs", () => {
	const saved = process.env.CRON_JOB_SECRET;
	afterAll(() => {
		if (saved === undefined) delete process.env.CRON_JOB_SECRET;
		else process.env.CRON_JOB_SECRET = saved;
	});

	it("answer only the cron", async () => {
		delete process.env.CRON_JOB_SECRET;
		for (const handler of [Evaluate.POST, Deliver.POST, Retention.POST]) {
			expect((await call(handler, req("POST", "/api/alerting/cron/x", {}))).status).toBe(401);
			expect((await call(handler, req("POST", "/api/alerting/cron/x", {}, undefined, { "x-cron-job": "wrong" }))).status).toBe(401);
		}
		expect(runRuleEvaluation).not.toHaveBeenCalled();
		expect((await call(Evaluate.POST, req("POST", "/api/alerting/cron/evaluate", {}, undefined, { "x-cron-job": "true" }))).status).toBe(200);
		expect(runRuleEvaluation).toHaveBeenCalledTimes(1);
		expect(purgeDataAccessRecords).not.toHaveBeenCalled();
		const retention = await call(Retention.POST, req("POST", "/api/alerting/cron/retention", {}, undefined, { "x-cron-job": "true" }));
		expect(retention.status).toBe(200);
		// SHIELD: agent data gateway — the daily job also ages out access records.
		expect(purgeDataAccessRecords).toHaveBeenCalledTimes(1);
		expect(retention.body).toMatchObject({ dataAccessRecordsDeleted: 2, dataAccessRecordsHeld: 1 });
	});
});
