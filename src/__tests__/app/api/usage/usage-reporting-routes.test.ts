/**
 * @jest-environment node
 *
 * SHIELD: usage reporting — the install's routes. GET /api/usage/reporting
 * needs `billing.read`; GET /api/usage/statement needs the licence admin
 * check and answers a JSON attachment, audited with the months only; POST
 * /api/usage/report/cron answers only the cron secret and is registered
 * hourly against a cron-only route. The daily usage job meters Base316 only
 * where Base316 is in use.
 */
const upsertJob = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...args), deleteJob: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/admin-access", () => ({ refuseUnlessLicenseAdmin: jest.fn(async () => null) }));
const mockAudit = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: (...args: unknown[]) => mockAudit(...args) }));
jest.mock("@/lib/usage/reporting", () => ({
	usageReportingStatus: jest.fn(),
	buildUsageStatement: jest.fn(),
	runUsageReporting: jest.fn(async () => ({ state: "on", sent: ["2026-11"] })),
}));
jest.mock("@/lib/usage/job", () => ({ runUsageMetering: jest.fn(async () => ({ month: "2026-11", organisations: 1, snapshots: 1, failed: 0, alerts: 0 })) }));
jest.mock("@/lib/base316/config", () => ({ usesBase316: jest.fn(() => false) }));
jest.mock("@/lib/billing/usage-recorder", () => ({
	reportMonthlyUsageToBase316: jest.fn(async () => ({ month: "2026-11", organisations: 1, recorded: 2, duplicates: 0, skipped: 0, failed: 0 })),
	// SHIELD: four-pillar billing.
	reportPillarUsageToBase316: jest.fn(async () => ({ day: "2026-11-17", organisations: 1, recorded: 5, duplicates: 0, alreadyReported: 0, failed: 0, skipped: 0 })),
}));

import * as Reporting from "@/app/api/usage/reporting/route";
import * as Statement from "@/app/api/usage/statement/route";
import * as ReportCron from "@/app/api/usage/report/cron/route";
import * as UsageCron from "@/app/api/usage/cron/route";
import { CRON_JOB_ROUTES } from "@/constants/route";
import { refuseUnlessLicenseAdmin } from "@/lib/licensing/admin-access";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { usageReportingStatus, buildUsageStatement, runUsageReporting } from "@/lib/usage/reporting";
import { USAGE_REPORT_CRON_ID, USAGE_REPORT_CRON_ROUTE, restoreUsageReportCron } from "@/lib/usage/reporting-cron";
import { usesBase316 } from "@/lib/base316/config";
import { reportMonthlyUsageToBase316, reportPillarUsageToBase316 } from "@/lib/billing/usage-recorder";

const mocked = <T,>(fn: T) => fn as unknown as jest.Mock;
const as = (permissions: string[] | null) =>
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
const cronRequest = (path: string, secret?: string) =>
	new Request(`http://localhost${path}`, { method: "POST", headers: secret ? { "x-cron-job": secret, "x-cron-id": "id" } : {} });

beforeEach(() => {
	jest.clearAllMocks();
	process.env.CRON_JOB_SECRET = "cron-secret-for-tests";
	mocked(usageReportingStatus).mockResolvedValue({ state: "on", destination: "portal.shield360.ai", lastSentAt: null, lastSentMonth: null, lastAttemptAt: null, lastError: null, nextAttemptAt: null, keyFingerprint: null, keyPinned: false });
});

describe("GET /api/usage/reporting", () => {
	it("needs billing.read", async () => {
		as(null);
		expect((await (Reporting.GET as any)(new Request("http://localhost/api/usage/reporting"), {})).status).toBe(401);
		as(["dashboard.read"]);
		expect((await (Reporting.GET as any)(new Request("http://localhost/api/usage/reporting"), {})).status).toBe(403);
		expect(usageReportingStatus).not.toHaveBeenCalled();
		as(["billing.read"]);
		const res = await (Reporting.GET as any)(new Request("http://localhost/api/usage/reporting"), {});
		expect(res.status).toBe(200);
		expect((await res.json()).data.state).toBe("on");
	});
});

describe("GET /api/usage/statement", () => {
	it("is for license admins only", async () => {
		mocked(refuseUnlessLicenseAdmin).mockResolvedValueOnce(Response.json({ err: "no" }, { status: 403 }));
		expect((await Statement.GET(new Request("http://localhost/api/usage/statement"))).status).toBe(403);
		expect(buildUsageStatement).not.toHaveBeenCalled();
	});

	it("answers the signed file as an attachment and audits the months, not the file", async () => {
		const file = { format: "shield360.usage-statement", version: 1, statement: "S360U1.x.y", contents: { licenseId: "lic_1", months: [{ month: "2026-11" }, { month: "2026-10" }] } };
		mocked(buildUsageStatement).mockResolvedValue({ ok: true, file, fileName: "shield360-usage-s360d_x-2026-11.json" });
		const res = await Statement.GET(new Request("http://localhost/api/usage/statement"));
		expect(res.status).toBe(200);
		expect(res.headers.get("content-disposition")).toBe('attachment; filename="shield360-usage-s360d_x-2026-11.json"');
		expect(mockAudit).toHaveBeenCalledWith({ action: "usage.statement.download", targetType: "license", metadata: { licenseId: "lic_1", months: "2026-11,2026-10" } });
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain("S360U1");
	});

	it("explains why there is no statement", async () => {
		mocked(buildUsageStatement).mockResolvedValue({ ok: false, reason: "not_licensed" });
		const res = await Statement.GET(new Request("http://localhost/api/usage/statement"));
		expect(res.status).toBe(409);
		expect((await res.json()).reason).toBe("not_licensed");
	});
});

describe("the reporting job", () => {
	it("answers only the cron secret", async () => {
		expect((await ReportCron.POST(cronRequest("/api/usage/report/cron"))).status).toBe(401);
		expect(runUsageReporting).not.toHaveBeenCalled();
		const res = await ReportCron.POST(cronRequest("/api/usage/report/cron", "cron-secret-for-tests"));
		expect(res.status).toBe(200);
		expect(runUsageReporting).toHaveBeenCalledTimes(1);
	});

	it("is registered hourly against a cron-only route", async () => {
		expect(CRON_JOB_ROUTES).toContain(USAGE_REPORT_CRON_ROUTE);
		await restoreUsageReportCron("http://localhost:3000");
		expect(upsertJob).toHaveBeenCalledWith(expect.objectContaining({ id: USAGE_REPORT_CRON_ID, schedule: "23 * * * *" }));
	});
});

describe("the daily usage job and Base316", () => {
	it("meters Base316 only where Base316 is in use", async () => {
		const quiet = await UsageCron.POST(cronRequest("/api/usage/cron", "cron-secret-for-tests"));
		expect(await quiet.json()).not.toHaveProperty("base316");
		expect(reportMonthlyUsageToBase316).not.toHaveBeenCalled();
		// SHIELD: four-pillar billing — self-hosted never reports usage.
		expect(reportPillarUsageToBase316).not.toHaveBeenCalled();
		mocked(usesBase316).mockReturnValue(true);
		const metered = await UsageCron.POST(cronRequest("/api/usage/cron", "cron-secret-for-tests"));
		const body = await metered.json();
		expect(body.base316).toMatchObject({ recorded: 2 });
		expect(body.pillars).toMatchObject({ day: "2026-11-17", recorded: 5 });
	});
});
