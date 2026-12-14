/**
 * @jest-environment node
 *
 * SHIELD: business command centers — the routes. Each reads the caller's own
 * organisation, project and database config (never one named in the
 * request), refuses a config of another organisation, works out what the
 * person may change from their permissions (nothing for an Auditor), and
 * "mark expected" checks its input, is held to the caller's scope and month,
 * and is audited without the item's name.
 */
const mockPrincipal = jest.fn();
const mockTenant = jest.fn();
const mockFinance = jest.fn(async () => ({ ok: true }));
const mockCompliance = jest.fn(async () => ({ ok: true }));
const mockAudit = jest.fn(async () => undefined);
const mockPrisma = {
	databaseConfig: { findUnique: jest.fn() },
	organisation: { findUnique: jest.fn(async () => ({ timezone: "UTC" })) },
	commandCenterAcknowledgement: { findFirst: jest.fn(async () => null), create: jest.fn(async () => ({})), deleteMany: jest.fn(async () => ({ count: 1 })) },
};

jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_key: string, handler: unknown) => handler }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: (...args: unknown[]) => mockPrincipal(...args) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: (...args: unknown[]) => mockTenant(...args) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockPrisma; } }));
jest.mock("@/lib/platform/command-center/finance", () => ({ financeCommandCenter: (...args: unknown[]) => mockFinance(...(args as [])) }));
jest.mock("@/lib/platform/command-center/compliance", () => ({ complianceCommandCenter: (...args: unknown[]) => mockCompliance(...(args as [])) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: (...args: unknown[]) => mockAudit(...(args as [])) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { ackKey } from "@/lib/platform/command-center/acknowledgements";
import { GET as financeGET } from "@/app/api/finance/command-center/route";
import { DELETE as expectedDELETE, POST as expectedPOST } from "@/app/api/finance/command-center/expected/route";
import { GET as complianceGET } from "@/app/api/compliance/command-center/route";

const principal = (permissions: string[], extra: Record<string, unknown> = {}) => ({ kind: "user", userId: "u1", organisationId: "org-a", permissions: new Set(permissions), ...extra });
const call = (handler: unknown, request: Request) => (handler as (r: Request) => Promise<Response>)(request);
const get = (path: string) => new Request(`http://localhost${path}`);
const send = (method: string, body: string) => new Request("http://localhost/api/finance/command-center/expected", { method, body });

beforeEach(() => {
	jest.clearAllMocks();
	mockTenant.mockResolvedValue([null, "cfg-a"]);
	mockPrisma.databaseConfig.findUnique.mockResolvedValue({ projectId: "proj-a", project: { organisationId: "org-a" } });
	mockPrincipal.mockResolvedValue(principal(["costs.read", "costs.manage", "budgets.read", "budgets.manage"]));
});

describe("GET /api/finance/command-center", () => {
	it("reads the caller's own scope, whatever the query names", async () => {
		const res = await call(financeGET, get("/api/finance/command-center?databaseConfigId=cfg-b&organisationId=org-b"));
		expect(res.status).toBe(200);
		expect(mockFinance).toHaveBeenCalledWith(
			expect.objectContaining({ organisationId: "org-a", projectId: "proj-a", databaseConfigId: "cfg-a" }),
			{ canReadBudgets: true, canManageBudgets: true, canManageCosts: true, organisationWide: true }
		);
	});

	it("refuses a database config of another organisation", async () => {
		mockPrisma.databaseConfig.findUnique.mockResolvedValue({ projectId: "proj-b", project: { organisationId: "org-b" } });
		const res = await call(financeGET, get("/api/finance/command-center"));
		expect(res.status).toBe(403);
		expect(mockFinance).not.toHaveBeenCalled();
	});

	it("refuses a caller with no project", async () => {
		mockTenant.mockResolvedValue(["No project", null]);
		expect((await call(financeGET, get("/api/finance/command-center"))).status).toBe(403);
		expect(mockFinance).not.toHaveBeenCalled();
	});

	it("offers a reader no changes", async () => {
		mockPrincipal.mockResolvedValue(principal(["costs.read"]));
		await call(financeGET, get("/api/finance/command-center"));
		expect(mockFinance).toHaveBeenCalledWith(expect.anything(), { canReadBudgets: false, canManageBudgets: false, canManageCosts: false, organisationWide: true });
	});

	it("offers an Auditor no changes whatever they hold", async () => {
		mockPrincipal.mockResolvedValue(principal(["costs.read", "costs.manage", "budgets.manage"], { auditor: { databaseConfigId: "cfg-a", expiresAt: null, ended: false } }));
		await call(financeGET, get("/api/finance/command-center"));
		expect(mockFinance).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ canManageBudgets: false, canManageCosts: false }));
	});
});

describe("POST and DELETE /api/finance/command-center/expected", () => {
	it("refuses malformed JSON and a key the command center did not raise", async () => {
		expect((await call(expectedPOST, send("POST", "{not json"))).status).toBe(400);
		expect((await call(expectedPOST, send("POST", JSON.stringify({ key: "budget:x" })))).status).toBe(400);
		expect((await call(expectedPOST, send("POST", JSON.stringify({ key: "model:\u0000x" })))).status).toBe(400);
		expect((await call(expectedPOST, send("POST", JSON.stringify({})))).status).toBe(400);
		expect(mockPrisma.commandCenterAcknowledgement.create).not.toHaveBeenCalled();
	});

	it("marks it for the caller's scope and this month, and audits the dimension, never the name", async () => {
		const res = await call(expectedPOST, send("POST", JSON.stringify({ key: "person:Ann Smith", databaseConfigId: "cfg-b", period: "2020-01" })));
		expect(res.status).toBe(200);
		const month = new Date().toISOString().slice(0, 7);
		expect(mockPrisma.commandCenterAcknowledgement.create).toHaveBeenCalledWith({
			data: { organisationId: "org-a", projectId: "proj-a", databaseConfigId: "cfg-a", kind: "spend_spike", itemKey: ackKey("person:Ann Smith"), periodKey: month, createdByUserId: "u1" },
		});
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "finance.spike.expected", metadata: { tenantId: "cfg-a", dimension: "person", period: month } }));
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain("Ann Smith");
		expect(JSON.stringify(mockPrisma.commandCenterAcknowledgement.create.mock.calls)).not.toContain("Ann Smith");
	});

	it("does not mark it twice", async () => {
		mockPrisma.commandCenterAcknowledgement.findFirst.mockResolvedValueOnce({ id: "x" } as never);
		const res = await call(expectedPOST, send("POST", JSON.stringify({ key: "model:gpt-4o" })));
		expect((await res.json()).data.created).toBe(false);
		expect(mockPrisma.commandCenterAcknowledgement.create).not.toHaveBeenCalled();
	});

	it("raises it again, within the caller's scope only", async () => {
		const res = await call(expectedDELETE, send("DELETE", JSON.stringify({ key: "model:gpt-4o" })));
		expect(res.status).toBe(200);
		expect(mockPrisma.commandCenterAcknowledgement.deleteMany).toHaveBeenCalledWith({ where: expect.objectContaining({ databaseConfigId: "cfg-a", organisationId: "org-a", itemKey: ackKey("model:gpt-4o") }) });
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "finance.spike.unexpected" }));
	});

	it("refuses an Auditor and a config of another organisation", async () => {
		mockPrincipal.mockResolvedValue(principal(["costs.manage"], { auditor: { databaseConfigId: "cfg-a", expiresAt: null, ended: false } }));
		expect((await call(expectedPOST, send("POST", JSON.stringify({ key: "model:gpt-4o" })))).status).toBe(403);
		mockPrincipal.mockResolvedValue(principal(["costs.manage"]));
		mockPrisma.databaseConfig.findUnique.mockResolvedValue({ projectId: "proj-b", project: { organisationId: "org-b" } });
		expect((await call(expectedPOST, send("POST", JSON.stringify({ key: "model:gpt-4o" })))).status).toBe(403);
		expect(mockPrisma.commandCenterAcknowledgement.create).not.toHaveBeenCalled();
		expect(mockAudit).not.toHaveBeenCalled();
	});
});

describe("GET /api/compliance/command-center", () => {
	const EDITOR = ["compliance.read", "risk.read", "inventory.read", "inventory.manage", "compliance.findings.manage", "compliance.legalhold.view", "compliance.legalhold.create", "compliance.legalhold.release", "compliance.evidence.export"];

	it("reads the caller's own database config with what their role allows", async () => {
		mockPrincipal.mockResolvedValue(principal(EDITOR));
		const res = await call(complianceGET, get("/api/compliance/command-center?databaseConfigId=cfg-b"));
		expect(res.status).toBe(200);
		expect(mockCompliance).toHaveBeenCalledWith("cfg-a", {
			auditor: false,
			canReadRisks: true,
			canReadInventory: true,
			canViewHolds: true,
			canDecideApps: true,
			canManageFindings: true,
			canPlaceHold: true,
			canReleaseHold: true,
			canExportEvidence: true,
		});
	});

	it("gives an Auditor nothing to change and no hold names", async () => {
		mockPrincipal.mockResolvedValue(principal(EDITOR, { auditor: { databaseConfigId: "cfg-a", expiresAt: null, ended: false } }));
		await call(complianceGET, get("/api/compliance/command-center"));
		expect(mockCompliance).toHaveBeenCalledWith("cfg-a", expect.objectContaining({ auditor: true, canViewHolds: false, canDecideApps: false, canManageFindings: false, canPlaceHold: false, canReleaseHold: false }));
	});

	it("refuses without a tenant", async () => {
		mockTenant.mockResolvedValue(["Unauthorized", null]);
		expect((await call(complianceGET, get("/api/compliance/command-center"))).status).toBe(401);
		mockTenant.mockResolvedValue(["Database config not in your organisation", null]);
		expect((await call(complianceGET, get("/api/compliance/command-center"))).status).toBe(403);
		expect(mockCompliance).not.toHaveBeenCalled();
	});
});
