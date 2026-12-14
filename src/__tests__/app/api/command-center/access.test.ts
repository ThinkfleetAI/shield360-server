/**
 * @jest-environment node
 *
 * SHIELD: business command centers — who reaches each command center, through
 * the real route wrappers and role views: a Finance person reads Finance's
 * and is refused Compliance's; an Auditor reads Compliance's and is refused
 * Finance's and every change; a Compliance-only principal is refused
 * Finance's. The handlers stand in for the reads.
 */
const mockModules = { enforced: true };
const everyModule = ["developer", "observability", "finance", "compliance", "security"];
jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => mockModules.enforced,
	holdsModule: jest.fn(async (_org: string, module: string) => everyModule.includes(module)),
}));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({
	...jest.requireActual("@/lib/licensing/enforcement"),
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/command-center/finance", () => ({ financeCommandCenter: jest.fn(async () => ({ ok: "finance" })) }));
jest.mock("@/lib/platform/command-center/compliance", () => ({ complianceCommandCenter: jest.fn(async () => ({ ok: "compliance" })) }));
jest.mock("@/lib/budgets/scope", () => ({
	...jest.requireActual("@/lib/budgets/scope"),
	budgetCaller: jest.fn(async () => ({ organisationId: "org-1", projectId: "p1", databaseConfigId: "cfg-1", userId: "u1", canManage: false })),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg-1"]) }));
jest.mock("@/lib/platform/command-center/acknowledgements", () => ({
	...jest.requireActual("@/lib/platform/command-center/acknowledgements"),
	markExpected: jest.fn(async () => ({ created: true })),
}));
jest.mock("@/lib/budgets/service", () => ({ organisationTimeZone: jest.fn(async () => "UTC") }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET as financeGET } from "@/app/api/finance/command-center/route";
import { POST as expectedPOST } from "@/app/api/finance/command-center/expected/route";
import { GET as complianceGET } from "@/app/api/compliance/command-center/route";
import { auditorMayRequest } from "@/lib/auditor/policy";
import { financeCommandCenter } from "@/lib/platform/command-center/finance";
import { complianceCommandCenter } from "@/lib/platform/command-center/compliance";
import { markExpected } from "@/lib/platform/command-center/acknowledgements";
import { moduleForApiPath } from "@/lib/modules/routes";
import { systemRole } from "@/lib/rbac/catalog";
import { currentPrincipal } from "@/lib/rbac/permissions";

const asRole = (roleKey: string, extra: Record<string, unknown> = {}) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org-1", roleKey, permissions: new Set(systemRole(roleKey)?.permissions ?? []), ...extra });
const call = (handler: unknown, request: Request) => (handler as (r: Request, c: unknown) => Promise<Response>)(request, {});
const FINANCE = "http://x/api/finance/command-center";
const COMPLIANCE = "http://x/api/compliance/command-center";
const EXPECTED = "http://x/api/finance/command-center/expected";
const AUDITOR = { auditor: { databaseConfigId: "cfg-1", expiresAt: null, ended: false } };

beforeEach(() => {
	jest.clearAllMocks();
	mockModules.enforced = true;
});

it("puts each command center in its own workspace's module", () => {
	expect(moduleForApiPath("/api/finance/command-center")).toBe("finance");
	expect(moduleForApiPath("/api/finance/command-center/expected")).toBe("finance");
	expect(moduleForApiPath("/api/compliance/command-center")).toBe("compliance");
});

describe("a Finance person", () => {
	it("reads Finance's command center", async () => {
		asRole("finance");
		expect((await call(financeGET, new Request(FINANCE))).status).toBe(200);
		expect(financeCommandCenter).toHaveBeenCalled();
	});

	it("is refused Compliance's, even with a wider grant", async () => {
		asRole("finance", { permissions: new Set(["*"]), projectRoleKey: "admin" });
		expect((await call(complianceGET, new Request(COMPLIANCE))).status).toBe(403);
		expect(complianceCommandCenter).not.toHaveBeenCalled();
	});
});

describe("an Auditor", () => {
	it("reads Compliance's command center, which their access allows", async () => {
		expect(auditorMayRequest("/api/compliance/command-center", "GET")).toBe(true);
		expect(auditorMayRequest("/api/finance/command-center", "GET")).toBe(false);
		asRole("auditor", AUDITOR);
		expect((await call(complianceGET, new Request(COMPLIANCE))).status).toBe(200);
		expect(complianceCommandCenter).toHaveBeenCalledWith("cfg-1", expect.objectContaining({ auditor: true, canDecideApps: false, canManageFindings: false, canPlaceHold: false, canReleaseHold: false }));
	});

	it("is refused Finance's command center and marking a spike", async () => {
		asRole("auditor", AUDITOR);
		expect((await call(financeGET, new Request(FINANCE))).status).toBe(403);
		const post = new Request(EXPECTED, { method: "POST", body: JSON.stringify({ key: "model:gpt-4o" }) });
		expect((await call(expectedPOST, post)).status).toBe(403);
		expect(financeCommandCenter).not.toHaveBeenCalled();
		expect(markExpected).not.toHaveBeenCalled();
	});
});

describe("a member with Finance read but no cost changes", () => {
	it("is refused marking a spike expected", async () => {
		asRole("finance", { permissions: new Set(["costs.read"]) });
		const post = new Request(EXPECTED, { method: "POST", body: JSON.stringify({ key: "model:gpt-4o" }) });
		expect((await call(expectedPOST, post)).status).toBe(403);
		expect(markExpected).not.toHaveBeenCalled();
	});
});

describe("someone without Finance", () => {
	it("is refused Finance's command center", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org-1", roleKey: "custom", permissions: new Set(["compliance.read"]) });
		expect((await call(financeGET, new Request(FINANCE))).status).toBe(403);
		expect(financeCommandCenter).not.toHaveBeenCalled();
	});
});
