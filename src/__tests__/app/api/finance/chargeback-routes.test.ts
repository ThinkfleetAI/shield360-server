/**
 * @jest-environment node
 *
 * SHIELD: chargeback routes. costs.read reads, costs.manage changes, both on
 * the organisation role; everything is held to the caller's organisation (an
 * id from another is not found); malformed JSON is a 400; the CSV import is
 * all or nothing; the statement splits the ledgers of every environment of
 * the organisation and only those, reconciles to their total, names an
 * environment it could not read, and exports with its working.
 */
const { createBudgetsDb } = require("../../../fixtures/budgets-db");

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
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/finance/ledger", () => ({ financeLedger: jest.fn() }));
jest.mock("@/lib/platform/governance/evidence-package/report-pdf", () => ({
	ReportPdfTooLargeError: class extends Error {},
	renderReportPdf: jest.fn(async () => new Uint8Array([37, 80, 68, 70])),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Root from "@/app/api/finance/chargeback/route";
import * as Centres from "@/app/api/finance/chargeback/cost-centres/route";
import * as Centre from "@/app/api/finance/chargeback/cost-centres/[id]/route";
import * as Mappings from "@/app/api/finance/chargeback/mappings/route";
import * as Import from "@/app/api/finance/chargeback/mappings/import/route";
import * as Rules from "@/app/api/finance/chargeback/rules/route";
import * as Statement from "@/app/api/finance/chargeback/statement/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { financeLedger } from "@/lib/platform/finance/ledger";
import { statementCsv } from "@/lib/platform/finance/chargeback/export";
import { monthWindow } from "@/lib/platform/finance/chargeback/statement";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
let db: any;

function as(permissions: string[], organisationId = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_admin", organisationId, roleKey: "custom", permissions: new Set(permissions) });
}

function req(method: string, path: string, body?: unknown, raw?: string) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: () => null },
		json: async () => JSON.parse(text),
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

const ledgerOf = (total: number, departments: [string, number][]) => ({
	window: { start: "", end: "", zone: "UTC" },
	currency: "USD",
	otherCurrencies: [],
	total,
	previousTotal: null,
	estimated: 0,
	billedShare: 1,
	parts: [],
	excluded: [],
	planValue: { covered: 0, untracked: 0, seatCost: 0 },
	waste: { unassignedSeatCost: 0, idleSeats: 0, idleSeatMonthlyCost: 0 },
	byVendor: [],
	byDepartment: departments.map(([key, amount]) => ({ key, label: key, amount, estimated: 0 })),
	byPerson: [],
	byKey: [],
	unattributed: Math.round((total - departments.reduce((a, [, v]) => a + v, 0)) * 100) / 100,
	freshness: { lastBillDay: "2026-09-30", unpricedResponses: 0, unpricedModels: [] },
	checks: { partsSumToTotal: true, vendorsSumToTotal: true, peopleSumToTotal: true, seatsMatchReport: true },
});

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createBudgetsDb();
	db.organisation.rows.push({ id: "org_a", timezone: "UTC", name: "Acme" }, { id: "org_b", timezone: "UTC", name: "Other" });
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "Platform" }, { id: "proj_a2", organisationId: "org_a", name: "Data" }, { id: "proj_b", organisationId: "org_b", name: "Theirs" });
	db.databaseConfig.rows.push(
		{ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: new Date(1), project: { name: "Platform", organisationId: "org_a" } },
		{ id: "cfg_a2", projectId: "proj_a2", environment: "production", createdAt: new Date(2), project: { name: "Data", organisationId: "org_a" } },
		{ id: "cfg_b", projectId: "proj_b", environment: "production", createdAt: new Date(3), project: { name: "Theirs", organisationId: "org_b" } }
	);
	// The statement asks for configs `where: { project: { organisationId } }`.
	const findConfigs = db.databaseConfig.findMany;
	db.databaseConfig.findMany = async (args: any = {}) => {
		const org = args.where?.project?.organisationId;
		const rows = await findConfigs({ orderBy: args.orderBy });
		return rows.filter((r: any) => !org || r.project?.organisationId === org);
	};
	db.user.rows.push({ id: "user_admin", email: "admin@a.example" });
	db.organisationUser.rows.push({ id: "m1", organisationId: "org_a", userId: "user_admin" });
	db.costCentre.rows.push({ id: "cc_theirs", organisationId: "org_b", name: "Theirs", code: "X-1", ownerUserId: null, createdAt: new Date(), updatedAt: new Date() });
	as(["costs.read", "costs.manage"]);
});

describe("permissions and input", () => {
	it("costs.read reads but cannot change anything", async () => {
		as(["costs.read"]);
		expect((await call(Root.GET, req("GET", "/api/finance/chargeback"))).body.data.canManage).toBe(false);
		for (const r of [
			await call(Root.PATCH, req("PATCH", "/api/finance/chargeback", { mode: "chargeback" })),
			await call(Centres.POST, req("POST", "/api/finance/chargeback/cost-centres", { name: "Eng", code: "CC-1" })),
			await call(Import.POST, req("POST", "/api/finance/chargeback/mappings/import", { csv: "kind,value,cost_centre_code\n" })),
		]) {
			expect(r.status).toBe(403);
		}
		as(["metrics.read"]);
		expect((await call(Statement.GET, req("GET", "/api/finance/chargeback/statement?month=2026-09"))).status).toBe(403);
	});

	it("refuses malformed JSON and invalid bodies", async () => {
		expect((await call(Centres.POST, req("POST", "/x", undefined, "{nope"))).status).toBe(400);
		expect((await call(Root.PATCH, req("PATCH", "/x", undefined, "{"))).status).toBe(400);
		expect((await call(Root.PATCH, req("PATCH", "/x", { mode: "invoice" }))).status).toBe(400);
		expect((await call(Centres.POST, req("POST", "/x", { name: "Eng", code: "=cmd" }))).status).toBe(400);
		expect((await call(Statement.GET, req("GET", "/api/finance/chargeback/statement?month=2026-13"))).status).toBe(400);
	});

	it("never reaches another organization's cost center", async () => {
		expect((await call(Centre.PATCH, req("PATCH", "/x", { name: "Mine" }), { id: "cc_theirs" })).status).toBe(404);
		expect((await call(Centre.DELETE, req("DELETE", "/x"), { id: "cc_theirs" })).status).toBe(404);
		expect((await call(Mappings.POST, req("POST", "/x", { costCentreId: "cc_theirs", kind: "department", value: "Eng" }))).status).toBe(404);
		expect((await call(Mappings.POST, req("POST", "/x", { costCentreId: "cc_theirs", kind: "project", value: "proj_b" }))).status).toBe(404);
		expect(db.costCentre.rows.find((c: any) => c.id === "cc_theirs").name).toBe("Theirs");
	});

	it("a rule's fixed percentages may not exceed 100, and targets must be this organization's", async () => {
		const eng = (await call(Centres.POST, req("POST", "/x", { name: "Eng", code: "CC-1" }))).body.data.id;
		expect((await call(Rules.POST, req("POST", "/x", { name: "R", method: "fixed", targets: [{ costCentreId: eng, percent: 101 }] }))).status).toBe(400);
		expect((await call(Rules.POST, req("POST", "/x", { name: "R", method: "even", targets: [{ costCentreId: "cc_theirs" }] }))).status).toBe(400);
		expect((await call(Rules.POST, req("POST", "/api/finance/chargeback/rules", { name: "R", method: "fixed", targets: [{ costCentreId: eng, percent: 60 }] }))).status).toBe(201);
		expect(mocked(writeAuditEvent)).toHaveBeenCalled();
	});
});

describe("CSV import", () => {
	it("is all or nothing, reports each bad line, and creates named cost centers", async () => {
		const bad = await call(Import.POST, req("POST", "/x", { csv: "kind,value,cost_centre_code,cost_centre_name\ndepartment,Engineering,CC-1,Engineering\nproject,Nope,CC-1,\nrobot,x,CC-1," }));
		expect(bad.status).toBe(200);
		expect(bad.body.data.errors.map((e: any) => e.line)).toEqual([3, 4]);
		expect(db.costCentreMapping.rows).toHaveLength(0);
		expect(db.costCentre.rows).toHaveLength(1);

		const csv = 'kind,value,cost_centre_code,cost_centre_name\ndepartment,Engineering,CC-1,Engineering\nproject,"Platform",CC-1,\napi_key,key_ci,CC-2,"IT, shared"\n';
		const dry = await call(Import.POST, req("POST", "/x", { csv, dryRun: true }));
		expect(dry.body.data).toEqual(expect.objectContaining({ dryRun: true, applied: 3, createdCostCentres: 2, errors: [] }));
		expect(db.costCentreMapping.rows).toHaveLength(0);
		const done = await call(Import.POST, req("POST", "/x", { csv }));
		expect(done.body.data).toEqual(expect.objectContaining({ applied: 3, createdCostCentres: 2 }));
		expect(db.costCentreMapping.rows.map((r: any) => [r.kind, r.value])).toEqual([["department", "Engineering"], ["project", "proj_a"], ["api_key", "key_ci"]]);
		expect(db.costCentre.rows.find((c: any) => c.code === "CC-2").name).toBe("IT, shared");
	});

	it("refuses a header without the required columns", async () => {
		const r = await call(Import.POST, req("POST", "/x", { csv: "a,b\n1,2" }));
		expect(r.body.data.errors[0].line).toBe(1);
	});
});

describe("statement", () => {
	it("splits every environment of the organization, and only those, and reconciles", async () => {
		mocked(financeLedger).mockImplementation(async (tenantId: string) => {
			if (tenantId === "cfg_a") return ledgerOf(1000, [["Engineering", 600]]);
			if (tenantId === "cfg_a2") throw new Error("clickhouse down");
			return ledgerOf(99999, []);
		});
		const eng = (await call(Centres.POST, req("POST", "/x", { name: "Eng", code: "CC-1" }))).body.data.id;
		await call(Mappings.POST, req("POST", "/x", { costCentreId: eng, kind: "department", value: "Engineering" }));
		await call(Root.PATCH, req("PATCH", "/x", { mode: "chargeback" }));

		const { status, body } = await call(Statement.GET, req("GET", "/api/finance/chargeback/statement?month=2026-09"));
		expect(status).toBe(200);
		const s = body.data;
		expect(mocked(financeLedger).mock.calls.map((c) => c[0]).sort()).toEqual(["cfg_a", "cfg_a2"]);
		expect(s).toEqual(expect.objectContaining({ mode: "chargeback", total: 1000, allocated: 600, unallocated: 400 }));
		expect(s.checks.reconciles).toBe(true);
		expect(s.skipped).toEqual([expect.objectContaining({ tenantId: "cfg_a2" })]);

		const csv = statementCsv(s);
		expect(csv).toMatch(/Ledger total,1000/);
		expect(csv).toMatch(/Department ""Engineering"" in the ledger for Platform \/ production/);
		expect(csv).toMatch(/Not included — Data \/ production/);
	});

	it("a month not over ends now; a future month is refused", () => {
		const now = new Date("2026-10-14T12:00:00.000Z");
		expect(monthWindow("2026-10", "UTC", now)).toEqual({ start: new Date("2026-10-01T00:00:00.000Z"), end: now, monthToDate: true });
		expect(monthWindow("2026-09", "UTC", now).end).toEqual(new Date("2026-10-01T00:00:00.000Z"));
		expect(() => monthWindow("2026-11", "UTC", now)).toThrow();
	});
});
