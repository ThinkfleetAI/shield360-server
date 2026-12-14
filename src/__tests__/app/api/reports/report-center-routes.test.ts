/**
 * @jest-environment node
 *
 * SHIELD: the report center's routes: who may generate (report_center.read:
 * administrators, the Security role, and a monitoring provider's staff under
 * a grant, for whom generating is a read), that a provider never gets names
 * or downloads, that every read is scoped to the caller's own environment,
 * that malformed input is refused with 400, that each type needs its module,
 * that every generation, view and download is audited, and the CVE impact
 * settings (read by the center's readers, changed only by reports.manage).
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
const mockProvider = { session: false };
jest.mock("@/lib/managed/access", () => ({
	isProviderSession: jest.fn(async () => mockProvider.session),
	providerActingFor: jest.fn(async () => (mockProvider.session ? "provider:shield360" : undefined)),
}));
const mockModules = { held: ["finance", "security"] as string[] };
jest.mock("@/lib/modules/entitlements", () => ({ holdsModule: jest.fn(async (_org: string, module: string) => mockModules.held.includes(module)) }));
jest.mock("@/lib/reports/ai-spend-risk/gather", () => ({ gatherAiSpendRiskData: jest.fn() }));
jest.mock("@/lib/reports/cve-impact/gather", () => ({ ...jest.requireActual("@/lib/reports/cve-impact/gather"), gatherCveImpactData: jest.fn() }));
jest.mock("@/lib/reports/posture/posture", () => ({ ...jest.requireActual("@/lib/reports/posture/posture"), gatherPostureData: jest.fn() }));
jest.mock("@/lib/alerts/email/transport", () => ({ emailSetup: jest.fn(() => ({ available: true })), getEmailTransport: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));

import * as Center from "@/app/api/reports/center/route";
import * as View from "@/app/api/reports/center/[id]/route";
import * as Download from "@/app/api/reports/center/[id]/download/route";
import * as Settings from "@/app/api/reports/cve-impact/settings/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { gatherAiSpendRiskData } from "@/lib/reports/ai-spend-risk/gather";
import { gatherCveImpactData } from "@/lib/reports/cve-impact/gather";
import { gatherPostureData } from "@/lib/reports/posture/posture";
import { parseGenerateInput } from "@/lib/reports/center/types";
import { providerMayRequest } from "@/lib/managed/policy";
import { PROVIDER_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { moduleForApiPath, moduleForPagePath } from "@/lib/modules/routes";
import * as m from "@/constants/messages/en";
import { readFileSync } from "fs";
import { join } from "path";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
let db: any;
const NOW = new Date("2026-11-20T12:00:00Z");

function as(permissions: string[] | readonly string[], organisationId: string | null = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_admin", organisationId: organisationId ?? undefined, roleKey: "custom", permissions: new Set(permissions) });
}

function req(method: string, path: string, body?: unknown, raw?: string) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = { method, url: `https://app.shield360.ai${path}`, headers: { get: () => null }, json: async () => JSON.parse(text), clone: () => request };
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params: Record<string, string> = {}) {
	const response: Response = await handler(request, { params });
	const type = response.headers.get("Content-Type") || "";
	const body = type.includes("pdf") ? Buffer.from((await response.json()) as Uint8Array) : type.includes("html") ? await response.text() : await response.json();
	return { status: response.status, body: body as any, headers: response.headers };
}

const audits = () => mocked(writeAuditEvent).mock.calls.map((c) => c[0]);
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;

const cveData = (advisory: string | null) => ({
	organisationName: "Acme Ltd",
	environmentName: "Shop / production",
	generatedAt: NOW,
	windowDays: 7,
	scope: advisory ? { kind: "advisory", advisory } : { kind: "all" },
	items: [],
	omitted: 0,
	unavailable: [],
	contact: { provider: null, recipients: 1 },
});

beforeEach(() => {
	jest.clearAllMocks();
	mockProvider.session = false;
	mockModules.held = ["finance", "security"];
	db = mockHolder.db = createAlertsDb();
	db.generatedReport = model("generatedReport", { prefix: "rep" });
	db.cveImpactReportSettings = model("cveImpactReportSettings", { prefix: "cis", unique: [["organisationId"]], defaults: () => ({ updatedAt: new Date() }) });
	db.organisation = model("organisation", { defaults: () => ({ timezone: "UTC" }) });
	db.organisation.rows.push({ id: "org_a", name: "Acme Ltd", timezone: "UTC" }, { id: "org_b", name: "Other", timezone: null });
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "Shop" }, { id: "proj_b", organisationId: "org_b", name: "Other" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a2", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	db.user.rows.push({ id: "user_admin", email: "admin@acme.example", name: "Admin" });
	db.organisationUser.rows.push({ id: "ou1", organisationId: "org_a", userId: "user_admin", role: "admin", accessExpiresAt: null });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(gatherAiSpendRiskData).mockImplementation(async (_t: unknown, period: any) => reportFixture({ period }));
	mocked(gatherCveImpactData).mockImplementation(async (_t: unknown, o: any) => cveData(o.scope.kind === "advisory" ? o.scope.advisory : null));
	mocked(gatherPostureData).mockImplementation(async () => ({ organisationName: "Acme Ltd", environmentName: "Shop", generatedAt: NOW, windowDays: 30, cves: null, impacts: { found: 0, notified: 0 }, alerts: null, findings: null, unavailable: [] }));
	as(["report_center.read"]);
});

const POST = (body: unknown, raw?: string) => call(Center.POST, req("POST", "/api/reports/center", body, raw));

describe("who may generate", () => {
	it("needs a signed-in member with report_center.read", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await POST({ type: "security_posture" })).status).toBe(401);
		as(["report_center.read"], null);
		expect((await POST({ type: "security_posture" })).status).toBe(403);
		as(["reports.read", "costs.read"]);
		expect((await POST({ type: "security_posture" })).status).toBe(403);
		expect((await call(Center.GET, req("GET", "/api/reports/center"))).status).toBe(403);
		expect(db.generatedReport.rows).toEqual([]);
	});

	it("is given to administrators, the Security role and a provider's staff, never to the Auditor", () => {
		expect(role("admin")).toContain("report_center.read");
		expect(role("security")).toContain("report_center.read");
		expect(PROVIDER_PERMISSIONS).toContain("report_center.read");
		expect(role("auditor")).not.toContain("report_center.read");
		const sql = readFileSync(join(__dirname, "../../../../../prisma/migrations/20271323800000_cve_impact_reports/migration.sql"), "utf8");
		expect(sql).toMatch(/array_append\("permissions", 'report_center\.read'\)[\s\S]*'admin', 'security'/);
	});

	it("lets a provider's POST through the request guard as a read, but never a download", () => {
		expect(providerMayRequest({ pathname: "/api/reports/center", method: "POST", ended: false, declaredKey: "report_center.read" })).toBe(true);
		expect(providerMayRequest({ pathname: "/api/reports/center/rep1", method: "GET", ended: false })).toBe(true);
		expect(providerMayRequest({ pathname: "/api/reports/center/rep1/download", method: "GET", ended: false, declaredKey: "report_center.read" })).toBe(false);
		expect(providerMayRequest({ pathname: "/api/reports/cve-impact/settings", method: "PUT", ended: false, declaredKey: "reports.manage" })).toBe(false);
		expect(providerMayRequest({ pathname: "/api/reports/center", method: "POST", ended: true, declaredKey: "report_center.read" })).toBe(false);
	});

	it("classifies the center as core, its settings as Security's, and keeps the spend report Finance's", () => {
		expect(moduleForPagePath("/reports")).toBe("core");
		expect(moduleForApiPath("/api/reports/center")).toBe("core");
		expect(moduleForApiPath("/api/reports/center/rep1/download")).toBe("core");
		expect(moduleForApiPath("/api/reports/cve-impact/settings")).toBe("security");
		expect(moduleForApiPath("/api/reports/ai-spend-risk")).toBe("finance");
	});
});

describe("generating", () => {
	it("refuses malformed input with 400", async () => {
		expect((await POST(undefined, "{nope")).status).toBe(400);
		for (const body of [null, [], { type: "payroll" }, { type: "cve_impact", advisory: "x y" }, { type: "cve_impact", windowDays: 90 }, { type: "security_posture", windowDays: 3 }, { type: "ai_spend_risk", period: "year" }, { type: "ai_spend_risk", period: "month", month: "2026-13" }, { type: "security_posture", tz: "Not/AZone" }]) {
			expect([body, (await POST(body)).status]).toEqual([body, 400]);
		}
		expect(db.generatedReport.rows).toEqual([]);
		expect(parseGenerateInput({ type: "cve_impact" })).toEqual([null, { type: "cve_impact", advisory: null, windowDays: 7 }]);
	});

	it("generates a CVE impact report for the caller's environment, keeps it and audits it", async () => {
		const response = await POST({ type: "cve_impact", advisory: "CVE-2025-29927", windowDays: 30 });
		expect(response.status).toBe(201);
		const [target, options] = mocked(gatherCveImpactData).mock.calls[0];
		expect(target).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" });
		expect(options).toMatchObject({ scope: { kind: "advisory", advisory: "CVE-2025-29927" }, windowDays: 30 });
		expect(db.generatedReport.rows).toHaveLength(1);
		expect(db.generatedReport.rows[0]).toMatchObject({ id: response.body.data.id, organisationId: "org_a", databaseConfigId: "cfg_a", type: "cve_impact", generatedByUserId: "user_admin", onBehalfOf: null, trigger: "on_demand", named: false });
		expect(audits()).toContainEqual(expect.objectContaining({ action: "report.generate", category: "access", targetId: response.body.data.id, metadata: expect.objectContaining({ tenantId: "cfg_a", type: "cve_impact", scope: { advisory: "CVE-2025-29927", windowDays: 30 } }) }));
	});

	it("refuses a type the organization's modules leave out", async () => {
		mockModules.held = ["finance"];
		const refused = await POST({ type: "cve_impact" });
		expect(refused.status).toBe(403);
		expect(refused.body.err).toBe(m.RC_TYPE_UNAVAILABLE);
		const listed = await call(Center.GET, req("GET", "/api/reports/center"));
		expect(listed.body.data.types).toEqual([
			{ type: "ai_spend_risk", available: true },
			{ type: "cve_impact", available: false },
			{ type: "security_posture", available: false },
			// SHIELD: managed tiers — needs a current managed service grant, which this organization has not given.
			{ type: "managed_monthly", available: false },
		]);
	});

	it("names people in the AI spend & risk report only for a reader who may see them, never for a provider", async () => {
		as(["report_center.read", "collector.read"]);
		await POST({ type: "ai_spend_risk", period: "last30" });
		expect(mocked(gatherAiSpendRiskData).mock.calls[0][2]).toMatchObject({ showPeople: true });
		expect(db.generatedReport.rows[0].named).toBe(true);

		mockProvider.session = true;
		as(PROVIDER_PERMISSIONS);
		await POST({ type: "ai_spend_risk", period: "last30" });
		expect(mocked(gatherAiSpendRiskData).mock.calls[1][2]).toMatchObject({ showPeople: false });
		expect(db.generatedReport.rows[1]).toMatchObject({ named: false, onBehalfOf: "provider:shield360" });
	});
});

describe("the history, viewing and downloading", () => {
	async function generated(type = "security_posture") {
		const response = await POST({ type });
		return response.body.data.id as string;
	}

	it("lists only the caller's environment, and views a report there as HTML", async () => {
		const id = await generated();
		db.generatedReport.rows.push({ id: "rep_other", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a2", type: "security_posture", title: "Other env", scope: {}, model: {}, named: false, trigger: "on_demand", generatedByUserId: null, onBehalfOf: null, createdAt: NOW });
		const list = await call(Center.GET, req("GET", "/api/reports/center"));
		expect(list.body.data.history.map((r: { id: string }) => r.id)).toEqual([id]);
		expect(list.body.data.history[0]).toMatchObject({ generatedBy: "Admin", canView: true, type: "security_posture" });

		const view = await call(View.GET, req("GET", `/api/reports/center/${id}`), { id });
		expect(view.status).toBe(200);
		expect(view.headers.get("Content-Type")).toContain("text/html");
		expect(view.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
		expect(view.body).toContain(m.POSTURE_TITLE);
		expect(audits()).toContainEqual(expect.objectContaining({ action: "report.view", targetId: id }));

		expect((await call(View.GET, req("GET", "/api/reports/center/rep_other"), { id: "rep_other" })).status).toBe(404);
		expect((await call(Download.GET, req("GET", "/api/reports/center/rep_other/download"), { id: "rep_other" })).status).toBe(404);
		expect((await call(View.GET, req("GET", "/api/reports/center/bad id"), { id: "bad id" })).status).toBe(400);
	});

	it("downloads the stored report as a PDF, and audits it", async () => {
		const id = await generated();
		const pdf = await call(Download.GET, req("GET", `/api/reports/center/${id}/download`), { id });
		expect(pdf.status).toBe(200);
		expect(pdf.headers.get("Content-Type")).toBe("application/pdf");
		expect(pdf.headers.get("Content-Disposition")).toMatch(/attachment; filename="shield360-security-posture_2026-\d\d-\d\d_.+\.pdf"/);
		expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");
		expect(audits()).toContainEqual(expect.objectContaining({ action: "report.download", targetId: id, metadata: expect.objectContaining({ format: "pdf" }) }));
	});

	it("lets a provider generate and read, but not download, and hides reports that name people", async () => {
		as(["report_center.read", "collector.read"]);
		await POST({ type: "ai_spend_risk", period: "last30" });
		const named = db.generatedReport.rows[0].id;
		mockProvider.session = true;
		as(PROVIDER_PERMISSIONS);
		const own = await generated();
		const list = await call(Center.GET, req("GET", "/api/reports/center"));
		expect(list.body.data.canDownload).toBe(false);
		expect(list.body.data.history.find((r: { id: string }) => r.id === named)).toMatchObject({ canView: false });
		expect((await call(View.GET, req("GET", `/api/reports/center/${named}`), { id: named })).status).toBe(403);
		expect((await call(View.GET, req("GET", `/api/reports/center/${own}`), { id: own })).status).toBe(200);
		const download = await call(Download.GET, req("GET", `/api/reports/center/${own}/download`), { id: own });
		expect(download.status).toBe(403);
		expect(download.body.err).toBe(m.RC_DOWNLOAD_FORBIDDEN);
	});

	it("refuses an environment of another organization", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await POST({ type: "security_posture" })).status).toBe(403);
		expect((await call(Center.GET, req("GET", "/api/reports/center"))).status).toBe(403);
	});
});

describe("CVE impact settings", () => {
	const PUT = (body: unknown, raw?: string) => call(Settings.PUT, req("PUT", "/api/reports/cve-impact/settings", body, raw));

	it("defaults to on for critical, high and KEV, sent to the administrators", async () => {
		const read = await call(Settings.GET, req("GET", "/api/reports/cve-impact/settings"));
		expect(read.status).toBe(200);
		expect(read.body.data).toMatchObject({ enabled: true, includeMedium: false, effectiveRecipients: 1, canManage: false, members: null });
	});

	it("changes only under reports.manage, validates input and audits counts, never addresses", async () => {
		expect((await PUT({ enabled: true, includeMedium: true, recipients: [] })).status).toBe(403);
		as(["report_center.read", "reports.manage"]);
		expect((await PUT(undefined, "{nope")).status).toBe(400);
		expect((await PUT({ enabled: "yes", includeMedium: true, recipients: [] })).status).toBe(400);
		expect((await PUT({ enabled: true, includeMedium: true, recipients: ["stranger@else.example"] })).status).toBe(400);
		const saved = await PUT({ enabled: true, includeMedium: true, recipients: ["ADMIN@acme.example"] });
		expect(saved.status).toBe(200);
		expect(saved.body.data).toMatchObject({ enabled: true, includeMedium: true, recipients: ["admin@acme.example"], canManage: true });
		const audit = audits().find((a: any) => a.action === "report.cve_impact.settings.update");
		expect(audit.metadata).toMatchObject({ enabled: true, includeMedium: true, recipients: 1 });
		expect(JSON.stringify(audit.metadata)).not.toContain("@");
	});

	it("is never changed by a provider", async () => {
		mockProvider.session = true;
		as([...PROVIDER_PERMISSIONS, "reports.manage"]);
		const read = await call(Settings.GET, req("GET", "/api/reports/cve-impact/settings"));
		expect(read.body.data).toMatchObject({ canManage: false, members: null, recipients: [] });
	});
});
