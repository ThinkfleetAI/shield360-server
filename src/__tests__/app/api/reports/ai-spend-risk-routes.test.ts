/**
 * @jest-environment node
 *
 * The AI spend & risk report's routes and its monthly email: who may download
 * and who may schedule, that the report covers the caller's own environment,
 * that malformed input is refused with 400, that recipients must be members,
 * that changes and downloads reach the audit log without addresses, and that
 * the job sends each month once however often it runs.
 */
const { createAlertsDb, model } = require("../../../fixtures/alerts-db");
const { reportFixture } = require("../../../fixtures/ai-spend-risk-data");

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
jest.mock("@/lib/reports/ai-spend-risk/gather", () => ({ gatherAiSpendRiskData: jest.fn() }));
jest.mock("@/lib/alerts/email/transport", () => ({
	emailSetup: jest.fn(() => ({ available: true, transport: "ses", from: "reports@shield360.example", region: "eu-west-1" })),
	getEmailTransport: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// The environment check of requireDbConfig is the session's; the caller's environment comes from resolveCollectorTenant here.
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));

import * as Report from "@/app/api/reports/ai-spend-risk/route";
import * as Schedule from "@/app/api/reports/ai-spend-risk/schedule/route";
import * as Cron from "@/app/api/reports/ai-spend-risk/cron/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { gatherAiSpendRiskData } from "@/lib/reports/ai-spend-risk/gather";
import { getEmailTransport } from "@/lib/alerts/email/transport";
import { MAX_ATTEMPTS, runDueReports, sendScheduledReport } from "@/lib/reports/ai-spend-risk/schedule";
import { dueMonthKey, monthPeriod, parseReportPeriod } from "@/lib/reports/ai-spend-risk/period";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { CRON_JOB_ROUTES } from "@/constants/route";
import { readFileSync } from "fs";
import { join } from "path";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
let db: any;
const send = jest.fn(async () => undefined);

function as(permissions: string[], organisationId: string | null = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: "user_admin",
		organisationId: organisationId ?? undefined,
		roleKey: "custom",
		permissions: new Set(permissions),
	});
}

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

async function call(handler: any, request: Request) {
	const response: Response = await handler(request, { params: {} });
	const type = response.headers.get("Content-Type") || "";
	// The test Response keeps its body as given: the PDF's bytes, the HTML's text, or the JSON's object.
	const body = type.includes("pdf") ? Buffer.from((await response.json()) as Uint8Array) : type.includes("html") ? Buffer.from(await response.text()) : await response.json();
	return { status: response.status, body: body as any, headers: response.headers };
}

const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const audits = () => mocked(writeAuditEvent).mock.calls.map((c) => c[0]);

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createAlertsDb();
	db.aiSpendRiskReportSchedule = model("aiSpendRiskReportSchedule", {
		prefix: "sch",
		unique: [["databaseConfigId"]],
		defaults: () => ({ enabled: false, recipients: [], lastPeriod: null, lastSentAt: null, attemptPeriod: null, attempts: 0, lastError: null, lockedUntil: null, updatedByUserId: null, createdAt: new Date(), updatedAt: new Date() }),
	});
	db.organisation = model("organisation", { defaults: () => ({ timezone: null }) });
	// Memberships carry their user, as the route selects it.
	db.organisationUser = model("organisationUser");
	db.organisation.rows.push({ id: "org_a", name: "Acme Ltd", timezone: "UTC" }, { id: "org_b", name: "Other", timezone: null });
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "Acme" }, { id: "proj_b", organisationId: "org_b", name: "Other" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	db.organisationUser.rows.push(
		{ id: "m1", organisationId: "org_a", userId: "user_admin", role: "admin", accessExpiresAt: null, user: { email: "Admin@acme.example", name: "Admin" } },
		{ id: "m2", organisationId: "org_a", userId: "user_cfo", role: "member", accessExpiresAt: null, user: { email: "cfo@acme.example", name: "CFO" } },
		{ id: "m3", organisationId: "org_a", userId: "user_aud", role: "auditor", accessExpiresAt: new Date("2030-01-01"), user: { email: "auditor@firm.example", name: "Auditor" } },
		{ id: "m4", organisationId: "org_b", userId: "user_b", role: "admin", accessExpiresAt: null, user: { email: "b@other.example", name: "B" } }
	);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(gatherAiSpendRiskData).mockImplementation(async (_target: unknown, period: any) => reportFixture({ period }));
	mocked(getEmailTransport).mockResolvedValue({ name: "ses", send });
	as(["*"]);
});

describe("downloading the report", () => {
	it("needs a signed-in caller with an organization and reports.read", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await call(Report.GET, req("GET", "/api/reports/ai-spend-risk"))).status).toBe(401);
		as(["reports.read"], null);
		expect((await call(Report.GET, req("GET", "/api/reports/ai-spend-risk"))).status).toBe(403);
		as(["costs.read", "metrics.read"]);
		const refused = await call(Report.GET, req("GET", "/api/reports/ai-spend-risk"));
		expect(refused.status).toBe(403);
		expect(refused.body.err).toMatch(/generate the ai spend and risk report/);
		expect(mocked(gatherAiSpendRiskData)).not.toHaveBeenCalled();
	});

	it("refuses an unknown format, zone or period with 400", async () => {
		as(["reports.read"]);
		for (const query of ["format=docx", "tz=Not/AZone", "period=year", "period=month&month=2026-13", "period=month", "period=month&month=2099-01"]) {
			const response = await call(Report.GET, req("GET", `/api/reports/ai-spend-risk?${query}`));
			expect([query, response.status]).toEqual([query, 400]);
		}
		expect(mocked(gatherAiSpendRiskData)).not.toHaveBeenCalled();
	});

	it("builds the caller's own environment as a PDF, and records the download", async () => {
		as(["reports.read"]);
		const response = await call(Report.GET, req("GET", "/api/reports/ai-spend-risk?format=pdf&period=month&month=2026-09"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("application/pdf");
		expect(response.headers.get("Content-Disposition")).toContain("shield360-ai-spend-risk_2026-09.pdf");
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(response.body.subarray(0, 5).toString()).toBe("%PDF-");
		const [target, period, options] = mocked(gatherAiSpendRiskData).mock.calls[0];
		expect(target).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" });
		expect(period).toMatchObject({ kind: "month", key: "2026-09" });
		// Without the collector's people, people are pseudonymised.
		expect(options).toMatchObject({ showPeople: false });
		expect(audits()).toEqual([expect.objectContaining({ action: "report.ai_spend_risk.export", category: "access", targetId: "cfg_a" })]);
	});

	it("names people only for a reader who may view the collector's people, in HTML too", async () => {
		as(["reports.read", "collector.read"]);
		const response = await call(Report.GET, req("GET", "/api/reports/ai-spend-risk?format=html"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toContain("text/html");
		expect(response.body.toString()).toContain("ana.lopez");
		expect(mocked(gatherAiSpendRiskData).mock.calls[0][2]).toMatchObject({ showPeople: true });

		as(["reports.read"]);
		const hidden = await call(Report.GET, req("GET", "/api/reports/ai-spend-risk?format=html"));
		expect(hidden.body.toString()).not.toContain("ana.lopez");
		expect(hidden.body.toString()).toContain("Person 1");
	});

	it("refuses an environment of another organization", async () => {
		as(["reports.read"]);
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(Report.GET, req("GET", "/api/reports/ai-spend-risk"))).status).toBe(403);
		expect(mocked(gatherAiSpendRiskData)).not.toHaveBeenCalled();
	});
});

describe("the monthly email's settings", () => {
	const PUT = (body: unknown, raw?: string) => call(Schedule.PUT, req("PUT", "/api/reports/ai-spend-risk/schedule", body, raw));

	it("reads under reports.read and changes only under reports.manage", async () => {
		as(["reports.read"]);
		const read = await call(Schedule.GET, req("GET", "/api/reports/ai-spend-risk/schedule"));
		expect(read.status).toBe(200);
		expect(read.body.data).toMatchObject({ enabled: false, recipients: [], canManage: false, members: null, emailAvailable: true });
		const refused = await PUT({ enabled: true, recipients: ["cfo@acme.example"] });
		expect(refused.status).toBe(403);
		expect(db.aiSpendRiskReportSchedule.rows).toHaveLength(0);
	});

	it("gives the report to every role that reads reports, and its schedule to administrators", () => {
		for (const key of ["compliance", "analyst", "member", "viewer"]) {
			expect([key, role(key).includes("reports.read"), role(key).includes("reports.manage")]).toEqual([key, true, false]);
		}
		expect(role("admin")).toEqual(expect.arrayContaining(["reports.read", "reports.manage"]));
		expect(role("provider")).not.toContain("reports.read");
		expect(role("auditor")).not.toContain("reports.read");
		const sql = readFileSync(join(__dirname, "../../../../../prisma/migrations/20261109120000_ai_spend_risk_report/migration.sql"), "utf8");
		expect(sql).toMatch(/array_append\("permissions", 'reports\.read'\)[\s\S]*'admin', 'compliance', 'analyst', 'member', 'viewer'/);
		expect(sql).toMatch(/array_append\("permissions", 'reports\.manage'\)[\s\S]*"key" = 'admin'/);
	});

	it("refuses malformed JSON and malformed settings with 400", async () => {
		as(["reports.read", "reports.manage"]);
		expect((await PUT(undefined, "{not json")).status).toBe(400);
		for (const body of [[], { enabled: "yes", recipients: [] }, { enabled: true, recipients: "cfo@acme.example" }, { enabled: true, recipients: [1] }, { enabled: true, recipients: [] }, { enabled: false, recipients: ["not-an-email"] }, { enabled: true, recipients: Array.from({ length: 21 }, (_, i) => `p${i}@acme.example`) }]) {
			const response = await PUT(body);
			expect([JSON.stringify(body).slice(0, 40), response.status]).toEqual([JSON.stringify(body).slice(0, 40), 400]);
		}
		expect(db.aiSpendRiskReportSchedule.rows).toHaveLength(0);
	});

	it("accepts only members as recipients: not another organization's, not an auditor", async () => {
		as(["reports.read", "reports.manage"]);
		for (const email of ["b@other.example", "auditor@firm.example", "stranger@acme.example"]) {
			const response = await PUT({ enabled: true, recipients: [email] });
			expect([email, response.status, response.body.err]).toEqual([email, 400, "Recipients must be members of this organization."]);
		}
	});

	it("saves the schedule, starts with the month in progress, and records the change without addresses", async () => {
		as(["reports.read", "reports.manage"]);
		const response = await PUT({ enabled: true, recipients: ["CFO@acme.example", "admin@acme.example"] });
		expect(response.status).toBe(200);
		const now = new Date();
		expect(response.body.data).toMatchObject({ enabled: true, recipients: ["cfo@acme.example", "Admin@acme.example"], canManage: true });
		expect(response.body.data.members.map((m: { email: string }) => m.email)).toEqual(["Admin@acme.example", "cfo@acme.example"]);
		const row = db.aiSpendRiskReportSchedule.rows[0];
		expect(row).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", lastPeriod: dueMonthKey(now, "UTC"), updatedByUserId: "user_admin" });
		const change = audits().find((a) => a.action === "report.ai_spend_risk.schedule.update");
		expect(change).toMatchObject({ category: "change", targetId: "cfg_a" });
		expect(JSON.stringify(audits())).not.toContain("acme.example");
	});
});

describe("the monthly job", () => {
	const NOW = new Date("2026-11-02T07:00:00Z");
	const schedule = (overrides: Record<string, unknown> = {}) =>
		db.aiSpendRiskReportSchedule.rows.push({
			id: `sch_${db.aiSpendRiskReportSchedule.rows.length + 1}`,
			organisationId: "org_a",
			projectId: "proj_a",
			databaseConfigId: "cfg_a",
			enabled: true,
			recipients: ["cfo@acme.example", "gone@acme.example"],
			lastPeriod: "2026-09",
			lastSentAt: null,
			attemptPeriod: null,
			attempts: 0,
			lastError: null,
			lockedUntil: null,
			...overrides,
		});

	it("answers only the cron, and is registered as a cron-only route", async () => {
		expect((await call(Cron.POST, req("POST", "/api/reports/ai-spend-risk/cron"))).status).toBe(401);
		expect(CRON_JOB_ROUTES).toContain("/api/reports/ai-spend-risk/cron");
		const ok = await call(Cron.POST, req("POST", "/api/reports/ai-spend-risk/cron", {}, undefined, { "x-cron-job": process.env.CRON_JOB_SECRET || "true" }));
		expect(ok.status).toBe(200);
		expect(ok.body).toMatchObject({ due: 0, sent: 0 });
	});

	it("waits for the new month to settle, then sends the month just ended once, however often it runs", async () => {
		schedule();
		// 1 November, 05:00: October's bills have not had a day to arrive.
		expect(await runDueReports({ now: new Date("2026-11-01T05:00:00Z") })).toMatchObject({ due: 0, sent: 0 });
		expect(await runDueReports({ now: NOW })).toMatchObject({ due: 1, sent: 1 });
		expect(await runDueReports({ now: NOW })).toMatchObject({ due: 0, sent: 0 });
		expect(await runDueReports({ now: new Date("2026-11-20T07:00:00Z") })).toMatchObject({ due: 0, sent: 0 });
		expect(send).toHaveBeenCalledTimes(1);
		const message = (send.mock.calls[0] as unknown[])[0] as any;
		// Only current members; the one who left gets nothing.
		expect(message.to).toEqual(["cfo@acme.example"]);
		expect(message.subject).toBe("AI spend & risk report for Acme Ltd, 2026-10");
		expect(message.attachments.map((a: { filename: string; contentType: string }) => [a.filename, a.contentType])).toEqual([
			["shield360-ai-spend-risk_2026-10.pdf", "application/pdf"],
			["shield360-ai-spend-risk_2026-10.html", "text/html; charset=utf-8"],
		]);
		expect(Buffer.from(message.attachments[0].content).subarray(0, 5).toString()).toBe("%PDF-");
		// The emailed report always pseudonymises people.
		expect(mocked(gatherAiSpendRiskData).mock.calls[0][2]).toMatchObject({ showPeople: false });
		expect(Buffer.from(message.attachments[1].content).toString()).not.toContain("ana.lopez");
		expect(mocked(gatherAiSpendRiskData).mock.calls[0][1]).toMatchObject({ kind: "month", key: "2026-10" });
		expect(db.aiSpendRiskReportSchedule.rows[0]).toMatchObject({ lastPeriod: "2026-10", lastError: null, lockedUntil: null });
		expect(audits()).toEqual([expect.objectContaining({ action: "report.ai_spend_risk.email", metadata: expect.objectContaining({ period: "2026-10", recipients: 1 }) })]);
		expect(JSON.stringify(audits())).not.toContain("acme.example");
	});

	it("does not send what another worker holds the lease on", async () => {
		schedule({ lockedUntil: new Date(NOW.getTime() + 60_000) });
		expect(await runDueReports({ now: NOW })).toMatchObject({ due: 1, busy: 1, sent: 0 });
		expect(send).not.toHaveBeenCalled();
	});

	it("never sends the same month twice when two runs overlap", async () => {
		schedule();
		const slow = jest.fn(async () => {
			// A second run starts while the first is still sending.
			const second = await runDueReports({ now: NOW, deps: { send: slow } });
			expect(second).toMatchObject({ busy: 1, sent: 0 });
			return 1;
		});
		expect(await runDueReports({ now: NOW, deps: { send: slow } })).toMatchObject({ sent: 1 });
		expect(slow).toHaveBeenCalledTimes(1);
	});

	it("retries a failure on the next run, at most a few times a month, and says why", async () => {
		schedule();
		mocked(getEmailTransport).mockResolvedValue(null);
		for (let i = 0; i < MAX_ATTEMPTS; i++) expect(await runDueReports({ now: NOW })).toMatchObject({ failed: 1 });
		expect(db.aiSpendRiskReportSchedule.rows[0]).toMatchObject({ lastPeriod: "2026-09", attempts: MAX_ATTEMPTS, attemptPeriod: "2026-10", lastError: "Email is not set up on this deployment.", lockedUntil: null });
		expect(await runDueReports({ now: NOW })).toMatchObject({ due: 0, skipped: 1, failed: 0 });
		// A new month starts the count again.
		mocked(getEmailTransport).mockResolvedValue({ name: "ses", send });
		expect(await runDueReports({ now: new Date("2026-12-02T07:00:00Z") })).toMatchObject({ sent: 1 });
		expect(db.aiSpendRiskReportSchedule.rows[0].lastPeriod).toBe("2026-11");
	});

	it("skips a schedule that is off, and records a month with no member left to send to", async () => {
		schedule({ enabled: false });
		schedule({ databaseConfigId: "cfg_other", recipients: ["gone@acme.example"] });
		expect(await runDueReports({ now: NOW })).toMatchObject({ due: 1, sent: 0, skipped: 1 });
		expect(send).not.toHaveBeenCalled();
		expect(db.aiSpendRiskReportSchedule.rows[1]).toMatchObject({ lastPeriod: "2026-10", lastError: expect.stringMatching(/None of the recipients/) });
		expect(await sendScheduledReport(db.aiSpendRiskReportSchedule.rows[1], "2026-10", "UTC", NOW)).toBe(0);
	});
});

describe("periods", () => {
	it("reads the last 30 days or a calendar month in the organization's zone, up to now", () => {
		const now = new Date("2026-10-19T12:00:00Z");
		const last = parseReportPeriod(new URLSearchParams(), "UTC", now)!;
		expect(last).toMatchObject({ kind: "last30", key: "last30", end: now });
		expect(now.getTime() - last.start.getTime()).toBe(30 * 86_400_000);
		const october = parseReportPeriod(new URLSearchParams("period=month&month=2026-10"), "Europe/London", now)!;
		expect(october.start.toISOString()).toBe("2026-09-30T23:00:00.000Z");
		expect(october.end).toEqual(now);
		const september = monthPeriod("2026-09", "Europe/London")!;
		expect(september.end.toISOString()).toBe("2026-09-30T22:59:59.999Z");
		expect(parseReportPeriod(new URLSearchParams("period=month&month=2026-11"), "UTC", now)).toBeNull();
	});

	it("is due from 06:00 on the 2nd in the organization's zone", () => {
		expect(dueMonthKey(new Date("2026-11-02T05:59:00Z"), "UTC")).toBe("2026-09");
		expect(dueMonthKey(new Date("2026-11-02T06:00:00Z"), "UTC")).toBe("2026-10");
		expect(dueMonthKey(new Date("2027-01-02T06:00:00Z"), "UTC")).toBe("2026-12");
		// In Sydney the 2nd begins earlier.
		expect(dueMonthKey(new Date("2026-11-01T20:00:00Z"), "Australia/Sydney")).toBe("2026-10");
	});
});
