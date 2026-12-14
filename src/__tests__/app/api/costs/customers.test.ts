/**
 * @jest-environment node
 *
 * SHIELD: cost per end customer — the Customers API: reading needs
 * costs.read and changing costs.manage; every read and write is held to the
 * caller's organisation, project and environment (never one named in the
 * body); malformed JSON and identifiers are refused with 400; settings
 * changes are audited by name; a Base316 connector is reachable only from its
 * own project and environment.
 */

type Row = Record<string, any>;
const db: { revenue: Row[]; settings: Row[]; connectors: Row[]; customers: Row[] } = { revenue: [], settings: [], connectors: [], customers: [] };
const CONFIGS: Record<string, { projectId: string; organisationId: string }> = {
	cfg_a: { projectId: "proj_a", organisationId: "org_a" },
	cfg_a_staging: { projectId: "proj_a", organisationId: "org_a" },
	cfg_b: { projectId: "proj_b", organisationId: "org_b" },
};

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: {
			findUnique: jest.fn(async ({ where }: Row) => (CONFIGS[where.id] ? { projectId: CONFIGS[where.id].projectId, project: { organisationId: CONFIGS[where.id].organisationId } } : null)),
			findMany: jest.fn(async ({ where }: Row) =>
				Object.entries(CONFIGS)
					.filter(([id, c]) => c.projectId === where.projectId && (where.environment === "production" ? id === "cfg_a" : id === "cfg_a_staging"))
					.map(([id]) => ({ id }))
			),
		},
		endCustomerRevenue: {
			findMany: jest.fn(async ({ where }: Row) => db.revenue.filter((r) => r.databaseConfigId === where.databaseConfigId && r.month === where.month)),
			upsert: jest.fn(async ({ create }: Row) => db.revenue.push(create)),
			deleteMany: jest.fn(async () => ({ count: 1 })),
		},
		endCustomerSettings: {
			findUnique: jest.fn(async ({ where }: Row) => db.settings.find((s) => s.organisationId === where.organisationId) ?? null),
			upsert: jest.fn(async ({ create }: Row) => db.settings.push(create)),
		},
		connectorInstance: { findFirst: jest.fn(async ({ where }: Row) => db.connectors.find((c) => c.id === where.id && c.projectId === where.projectId && c.category === where.category) ?? null) },
		endCustomerUsagePush: { findMany: jest.fn(async () => []) },
		endCustomer: { findMany: jest.fn(async () => db.customers), findUnique: jest.fn(async () => null), update: jest.fn() },
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(async () => ({ id: "org_a" })),
	getCurrentProjectForOrganisation: jest.fn(async () => ({ id: "proj_a" })),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: any) => handler }));
jest.mock("@/lib/platform/retention/store", () => ({ resetContentPolicyCache: jest.fn(), contentPolicyFor: jest.fn(async () => ({ customerIdentity: { hashTenants: false } })) }));
jest.mock("@/lib/platform/end-customers/costs", () => ({
	readCustomerCosts: jest.fn(async () => ({ customers: [] })),
	readCustomerDetail: jest.fn(async (_t: string, _w: unknown, customer: string) => ({ customer, byApp: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));

import * as Report from "@/app/api/costs/customers/route";
import * as Detail from "@/app/api/costs/customers/detail/route";
import * as Revenue from "@/app/api/costs/customers/revenue/route";
import * as Import from "@/app/api/costs/customers/revenue/import/route";
import * as Settings from "@/app/api/costs/customers/settings/route";
import * as Preview from "@/app/api/costs/customers/base316/preview/route";
import * as Pushes from "@/app/api/costs/customers/base316/pushes/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { readCustomerDetail } from "@/lib/platform/end-customers/costs";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

function as(permissions: string[], organisationId: string | null = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_admin", organisationId: organisationId ?? undefined, roleKey: "custom", permissions: new Set(permissions) });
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

async function call(handler: any, request: Request) {
	const response = await handler(request, { params: {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

beforeEach(() => {
	jest.clearAllMocks();
	db.revenue = [];
	db.settings = [];
	db.customers = [];
	db.connectors = [
		{ id: "billing:c1", category: "billing", type: "base316_billing", projectId: "proj_a", environment: "production", settings: "{}", secretRef: null, metadata: "{}", status: "active", name: "B" },
		{ id: "billing:c2", category: "billing", type: "base316_billing", projectId: "proj_a", environment: "staging", settings: "{}", secretRef: null, metadata: "{}", status: "active", name: "S" },
	];
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("permissions", () => {
	it("refuses callers who are not signed in", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await call(Revenue.GET, req("GET", "/api/costs/customers/revenue"))).status).toBe(401);
		expect((await call(Report.POST, req("POST", "/api/costs/customers", {}))).status).toBe(401);
	});

	it("lets costs.read read but not change revenue or settings", async () => {
		as(["costs.read"]);
		expect((await call(Revenue.GET, req("GET", "/api/costs/customers/revenue?month=2026-10"))).status).toBe(200);
		expect((await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", { customer: "acme", month: "2026-10", amount: 10 }))).status).toBe(403);
		expect((await call(Import.POST, req("POST", "/api/costs/customers/revenue/import", { csv: "customer,month,amount\na,2026-10,1" }))).status).toBe(403);
		expect((await call(Settings.PUT, req("PUT", "/api/costs/customers/settings", { hashTenantIds: true }))).status).toBe(403);
		expect((await call(Preview.POST, req("POST", "/api/costs/customers/base316/preview", { connectorId: "billing:c1" }))).status).toBe(403);
		expect(db.revenue).toEqual([]);
	});

	it("refuses a role without costs.read", async () => {
		as(["metrics.read"]);
		expect((await call(Report.POST, req("POST", "/api/costs/customers", {}))).status).toBe(403);
		expect((await call(Revenue.GET, req("GET", "/api/costs/customers/revenue"))).status).toBe(403);
	});

	it("refuses an environment of another organisation", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", { customer: "acme", month: "2026-10", amount: 10 }))).status).toBe(403);
		expect(db.revenue).toEqual([]);
	});
});

describe("revenue", () => {
	it("writes to the caller's environment, whatever the body says", async () => {
		const res = await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", { customer: "acme", month: "2026-10", amount: "1,200", currency: "eur", databaseConfigId: "cfg_b" }));
		expect(res.status).toBe(200);
		expect(db.revenue).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", customerId: "acme", month: "2026-10", amount: 1200, currency: "EUR", source: "manual", updatedByUserId: "user_admin" })]);
		expect(writeAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "costs.customers.revenue.update", outcome: "success" }), expect.anything(), expect.anything());
	});

	it("refuses malformed JSON and bad fields with 400", async () => {
		expect((await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", undefined, "{not json"))).status).toBe(400);
		expect((await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", undefined, "[1]"))).status).toBe(400);
		expect((await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", { customer: "", month: "2026-10", amount: 1 }))).status).toBe(400);
		expect((await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", { customer: "a\u0000b", month: "2026-10", amount: 1 }))).status).toBe(400);
		expect((await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", { customer: "a", month: "Oct", amount: 1 }))).status).toBe(400);
		expect((await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", { customer: "a", month: "2026-10", amount: -1 }))).status).toBe(400);
		expect((await call(Revenue.PUT, req("PUT", "/api/costs/customers/revenue", { customer: "a", month: "2026-10", amount: 1, currency: "dollars" }))).status).toBe(400);
		expect((await call(Revenue.DELETE, req("DELETE", "/api/costs/customers/revenue", undefined, "nope"))).status).toBe(400);
		expect((await call(Revenue.GET, req("GET", "/api/costs/customers/revenue?month=13-2026"))).status).toBe(400);
		expect(db.revenue).toEqual([]);
	});

	it("imports CSV all or nothing", async () => {
		const bad = await call(Import.POST, req("POST", "/api/costs/customers/revenue/import", { csv: "customer,month,amount\na,2026-10,1\nb,2026-10,x" }));
		expect(bad.status).toBe(400);
		expect(bad.body.err).toContain("Line 3");
		expect(db.revenue).toEqual([]);
		const ok = await call(Import.POST, req("POST", "/api/costs/customers/revenue/import", { csv: "customer,month,amount\na,2026-10,1\nb,2026-10,2" }));
		expect(ok.body.data).toEqual({ imported: 2 });
		expect(db.revenue.map((r) => [r.databaseConfigId, r.customerId, r.source])).toEqual([
			["cfg_a", "a", "csv"],
			["cfg_a", "b", "csv"],
		]);
		expect((await call(Import.POST, req("POST", "/api/costs/customers/revenue/import", { csv: 5 }))).status).toBe(400);
	});
});

describe("settings", () => {
	it("validates, saves and audits the names of what changed", async () => {
		expect((await call(Settings.PUT, req("PUT", "/api/costs/customers/settings", { costShareThreshold: 50 }))).status).toBe(400);
		expect((await call(Settings.PUT, req("PUT", "/api/costs/customers/settings", { hashTenantIds: "yes" }))).status).toBe(400);
		const res = await call(Settings.PUT, req("PUT", "/api/costs/customers/settings", { hashTenantIds: true, costShareThreshold: 0.25 }));
		expect(res.body.data).toEqual({ settings: { hashTenantIds: true, costShareThreshold: 0.25 }, changed: ["hashTenantIds", "costShareThreshold"] });
		expect(db.settings).toEqual([expect.objectContaining({ organisationId: "org_a", hashTenantIds: true, costShareThreshold: 0.25 })]);
		expect(writeAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "costs.customers.settings.update", metadata: expect.objectContaining({ changed: "hashTenantIds,costShareThreshold" }) }),
			expect.anything()
		);
	});
});

describe("reads", () => {
	it("refuses a bad customer id on the drill-down and passes '' for untagged", async () => {
		expect((await call(Detail.POST, req("POST", "/api/costs/customers/detail", { customer: "x".repeat(300) }))).status).toBe(400);
		expect((await call(Detail.POST, req("POST", "/api/costs/customers/detail", { customer: 5 }))).status).toBe(400);
		expect((await call(Detail.POST, req("POST", "/api/costs/customers/detail", { customer: "" }))).status).toBe(200);
		expect(mocked(readCustomerDetail).mock.calls[0][0]).toBe("cfg_a");
		expect(mocked(readCustomerDetail).mock.calls[0][2]).toBe("");
	});
});

describe("Base316 connector routes", () => {
	it("reach only the caller's project's connector serving the caller's environment", async () => {
		expect((await call(Pushes.GET, req("GET", "/api/costs/customers/base316/pushes?connectorId=billing:c1"))).status).toBe(200);
		expect((await call(Pushes.GET, req("GET", "/api/costs/customers/base316/pushes?connectorId=billing:c2"))).status).toBe(409);
		expect((await call(Pushes.GET, req("GET", "/api/costs/customers/base316/pushes?connectorId=billing:nope"))).status).toBe(404);
		expect((await call(Pushes.GET, req("GET", "/api/costs/customers/base316/pushes?connectorId=spend:c1"))).status).toBe(400);
		expect((await call(Preview.POST, req("POST", "/api/costs/customers/base316/preview", undefined, "{"))).status).toBe(400);
	});

	it("asks for a meter before previewing", async () => {
		const res = await call(Preview.POST, req("POST", "/api/costs/customers/base316/preview", { connectorId: "billing:c1" }));
		expect(res.status).toBe(400);
	});
});
