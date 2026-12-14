import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * The vendor oversight API: who may read, change and export vendors and the
 * procurement standard; that every read and write is the caller's own
 * environment (and its organisation), whatever the request says; that
 * malformed JSON and invalid ids are refused; that the standard needs a
 * second person to approve it; and that changes reach the audit log without
 * the free text.
 */
const { createVendorsDb } = require("../../../fixtures/vendors-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [] })), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/governance/inventory", () => ({ getInventory: jest.fn() }));
jest.mock("@/lib/platform/governance/inventory/asset-names", () => ({ assetNames: jest.fn(async () => ({ "model:pricing-glm-v3": "Pricing GLM v3" })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/governance/vendors/route";
import * as One from "@/app/api/governance/vendors/[id]/route";
import * as Export from "@/app/api/governance/vendors/export/route";
import * as Standard from "@/app/api/governance/vendors/standard/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { getInventory } from "@/lib/platform/governance/inventory";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
	async text() {
		return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const CFG_A = "cfg_a_00000001";
const CFG_B = "cfg_b_00000001";
const READ = ["inventory.read"];
const MANAGE = ["inventory.read", "inventory.manage"];

const as = (permissions: string[] | null, userId = "user_a") =>
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
const inConfig = (tenant: string, userId = "user_a") => {
	mocked(resolveCollectorTenant).mockResolvedValue([null, tenant]);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId, databaseConfigId: tenant }]);
};

const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(url(path), { method, headers: { "Content-Type": "application/json" }, body });
const ctx = (id: string) => ({ params: { id } });
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event as { action: string; metadata?: Record<string, unknown> });
const vendors = () => mockHolder.db.aiVendor.rows as Record<string, any>[];

const asset = (key: string, type: string, name: string, owner = "") => ({ key, type, name, status: "approved", active: true, lastSeen: null, record: owner ? { owner } : null });

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createVendorsDb({
		configs: [
			{ id: CFG_A, organisationId: "org_a", projectId: "prj_a" },
			{ id: CFG_B, organisationId: "org_b", projectId: "prj_b" },
		],
		findings: [{ id: "fnda00000001", databaseConfigId: CFG_A, title: "SOC 2 report missing", severity: "high" }],
	});
	mocked(getInventory).mockResolvedValue({ assets: [asset("vendor:openai", "vendor", "openai", "Ana"), asset("model:pricing-glm-v3", "model", "pricing-glm-v3")] });
	as(MANAGE);
	inConfig(CFG_A);
});

describe("GET /api/governance/vendors", () => {
	it("refuses without sign-in and without the inventory view", async () => {
		as(null);
		expect((await List.GET(get("/api/governance/vendors"))).status).toBe(401);
		as(["dashboard.read"]);
		expect((await List.GET(get("/api/governance/vendors"))).status).toBe(403);
	});

	it("lists the environment's records and the inventory's unrecorded vendors, with options only for a manager", async () => {
		await List.POST(send("POST", "/api/governance/vendors", JSON.stringify({ name: "Milliman", category: "professional_services" })));
		as(READ);
		const read = await (await List.GET(get("/api/governance/vendors?options=1"))).json();
		expect(read.data.rows.map((r: { vendorKey: string; vendor: unknown }) => [r.vendorKey, !!r.vendor])).toEqual([
			["vendor:milliman", true],
			["vendor:openai", false],
		]);
		expect(read.data).toMatchObject({ canManage: false, options: null, inventoryRead: true, standard: { version: null }, summary: { total: 2, unrecorded: 1 } });
		as(MANAGE);
		const managed = await (await List.GET(get("/api/governance/vendors?options=1&unrecorded=1"))).json();
		expect(managed.data.rows).toHaveLength(1);
		expect(managed.data.options.systems).toEqual([{ key: "model:pricing-glm-v3", name: "pricing-glm-v3", type: "model" }]);
		expect(managed.data.options.findings).toEqual([expect.objectContaining({ id: "fnda00000001" })]);
	});

	it("reads only the caller's own environment, whatever the query says", async () => {
		await List.POST(send("POST", "/api/governance/vendors", JSON.stringify({ name: "Milliman", category: "professional_services" })));
		inConfig(CFG_B);
		mocked(getInventory).mockResolvedValue({ assets: [] });
		const body = await (await List.GET(get(`/api/governance/vendors?databaseConfigId=${CFG_A}`))).json();
		expect(body.data.rows).toEqual([]);
	});
});

describe("POST /api/governance/vendors", () => {
	it("needs the permission to maintain the inventory", async () => {
		as(READ);
		expect((await List.POST(send("POST", "/api/governance/vendors", JSON.stringify({ name: "Acme", category: "other" })))).status).toBe(403);
		expect(vendors()).toEqual([]);
	});

	it("refuses malformed JSON and invalid fields with 400", async () => {
		expect((await List.POST(send("POST", "/api/governance/vendors", "{nope"))).status).toBe(400);
		const bad = await List.POST(send("POST", "/api/governance/vendors", JSON.stringify({ name: "Acme", category: "bank" })));
		expect(bad.status).toBe(400);
		expect((await bad.json()).field).toBe("category");
		expect(vendors()).toEqual([]);
	});

	it("records the vendor in the caller's environment, never the body's, and audits ids and choices only", async () => {
		const res = await List.POST(
			send("POST", "/api/governance/vendors", JSON.stringify({ vendorKey: "vendor:openai", name: "OpenAI", category: "ai_provider", services: "Jane Doe's pricing model", databaseConfigId: CFG_B }))
		);
		expect(res.status).toBe(201);
		expect(vendors()).toEqual([expect.objectContaining({ databaseConfigId: CFG_A, vendorKey: "vendor:openai", origin: "inventory" })]);
		const created = audits().find((a) => a.action === "vendor.create")!;
		expect(created.metadata).toMatchObject({ tenantId: CFG_A, vendorKey: "vendor:openai", category: "ai_provider" });
		expect(JSON.stringify(audits())).not.toContain("Jane");
		expect((await List.POST(send("POST", "/api/governance/vendors", JSON.stringify({ vendorKey: "vendor:openai", name: "OpenAI", category: "ai_provider" })))).status).toBe(409);
	});
});

describe("/api/governance/vendors/:id", () => {
	const create = async (body: Record<string, unknown> = {}) => (await (await List.POST(send("POST", "/api/governance/vendors", JSON.stringify({ name: "Acme", category: "ai_provider", ...body })))).json()).data;

	it("refuses an id that is not one with 400", async () => {
		expect((await One.GET(get("/api/governance/vendors/..%2Fx"), routeContext(ctx("../x")))).status).toBe(400);
		expect((await One.PATCH(send("PATCH", "/api/governance/vendors/x", "{}"), routeContext(ctx("x!")))).status).toBe(400);
		expect((await One.DELETE(new Request(url("/api/governance/vendors/x"), { method: "DELETE" }), routeContext(ctx("x!")))).status).toBe(400);
	});

	it("shows the record judged against the standard, with its systems by name and its findings' statuses", async () => {
		const v = await create({ systems: [{ assetKey: "model:pricing-glm-v3" }], findingIds: ["fnda00000001"] });
		as(READ);
		const body = await (await One.GET(get(`/api/governance/vendors/${v.id}`), routeContext(ctx(v.id)))).json();
		expect(body.data).toMatchObject({ vendor: { id: v.id }, assessment: { status: "missing" }, assetNames: { "model:pricing-glm-v3": "Pricing GLM v3" }, canManage: false });
		expect(body.data.findings).toEqual([{ id: "fnda00000001", severity: "high", status: "open", dueDate: "2026-12-01" }]);
		expect(JSON.stringify(body.data.findings)).not.toContain("SOC 2 report missing");
	});

	it("finds nothing in another environment: no read, change or removal", async () => {
		const v = await create();
		inConfig(CFG_B, "user_b");
		expect((await One.GET(get(`/api/governance/vendors/${v.id}`), routeContext(ctx(v.id)))).status).toBe(404);
		expect((await One.PATCH(send("PATCH", `/api/governance/vendors/${v.id}`, JSON.stringify({ services: "x" })), routeContext(ctx(v.id)))).status).toBe(404);
		expect((await One.DELETE(new Request(url(`/api/governance/vendors/${v.id}`), { method: "DELETE" }), routeContext(ctx(v.id)))).status).toBe(404);
		expect(vendors()).toHaveLength(1);
	});

	it("changes fields with the manage permission, audits the field names but not their values, and refuses malformed JSON", async () => {
		const v = await create();
		as(READ);
		expect((await One.PATCH(send("PATCH", `/api/governance/vendors/${v.id}`, JSON.stringify({ auditRights: true })), routeContext(ctx(v.id)))).status).toBe(403);
		as(MANAGE);
		expect((await One.PATCH(send("PATCH", `/api/governance/vendors/${v.id}`, "{"), routeContext(ctx(v.id)))).status).toBe(400);
		const res = await One.PATCH(send("PATCH", `/api/governance/vendors/${v.id}`, JSON.stringify({ auditRights: true, riskReason: "Ana's notes" })), routeContext(ctx(v.id)));
		expect(res.status).toBe(200);
		expect((await res.json()).data.changed.sort()).toEqual(["auditRights", "riskReason"]);
		const update = audits().find((a) => a.action === "vendor.update")!;
		expect(update.metadata).toMatchObject({ changed: "auditRights,riskReason" });
		expect(JSON.stringify(audits())).not.toContain("Ana's notes");
	});

	it("removes the record with the manage permission", async () => {
		const v = await create();
		const res = await One.DELETE(new Request(url(`/api/governance/vendors/${v.id}`), { method: "DELETE" }), routeContext(ctx(v.id)));
		expect(res.status).toBe(200);
		expect(vendors()).toEqual([]);
		expect(audits().map((a) => a.action)).toContain("vendor.delete");
	});
});

describe("GET /api/governance/vendors/export", () => {
	it("refuses an unknown format, and exports CSV or JSON of the caller's environment, recorded in the audit log", async () => {
		await List.POST(send("POST", "/api/governance/vendors", JSON.stringify({ name: "Milliman", category: "professional_services", auditRights: true })));
		as(READ);
		expect((await Export.GET(get("/api/governance/vendors/export?format=xml"))).status).toBe(400);
		const csv = await (await Export.GET(get("/api/governance/vendors/export?format=csv"))).text();
		expect(csv.split("\n")[0]).toContain("Vendor key");
		expect(csv).toContain("vendor:milliman");
		const json = JSON.parse(await (await Export.GET(get("/api/governance/vendors/export?format=json"))).text());
		expect(json.vendors.map((v: { vendorKey: string }) => v.vendorKey)).toEqual(["vendor:milliman", "vendor:openai"]);
		expect(json.vendors[0]).toMatchObject({ contract: { auditRights: true }, dueDiligence: { standardVersion: null } });
		expect(audits().filter((a) => a.action === "vendor.export").map((a) => a.metadata?.format)).toEqual(["csv", "json"]);
	});

	it("needs the inventory view", async () => {
		as(["dashboard.read"]);
		expect((await Export.GET(get("/api/governance/vendors/export?format=csv"))).status).toBe(403);
	});
});

describe("/api/governance/vendors/standard", () => {
	const put = (body: unknown) => Standard.PUT(send("PUT", "/api/governance/vendors/standard", typeof body === "string" ? body : JSON.stringify(body)));
	const act = (action: string) => Standard.POST(send("POST", "/api/governance/vendors/standard", JSON.stringify({ action })));

	it("drafts with the manage permission, refuses malformed JSON, bad fields and unknown actions", async () => {
		as(READ);
		expect((await put({ requirements: ["insurance"] })).status).toBe(403);
		as(MANAGE);
		expect((await put("{")).status).toBe(400);
		expect((await put({ requirements: ["vibes"] })).status).toBe(400);
		expect((await act("publish")).status).toBe(400);
		expect((await put({ requirements: ["insurance"], organisationId: "org_b" })).status).toBe(201);
		expect(mockHolder.db.vendorProcurementStandard.rows).toEqual([expect.objectContaining({ organisationId: "org_a", version: 1, status: "draft" })]);
	});

	it("needs someone other than the drafter to approve, then the vendors are judged against it", async () => {
		await put({ requirements: ["audit_rights"], effectiveDate: "2026-01-01" });
		expect((await act("approve")).status).toBe(403);
		inConfig(CFG_A, "user_b");
		as(MANAGE, "user_b");
		expect((await act("approve")).status).toBe(200);
		expect(audits().map((a) => a.action)).toEqual(expect.arrayContaining(["vendor_standard.draft", "vendor_standard.approve"]));
		as(READ);
		const view = await (await Standard.GET(get("/api/governance/vendors/standard"))).json();
		expect(view.data).toMatchObject({ inForce: { version: 1, requirements: ["audit_rights"] }, draft: null, canManage: false });
		const list = await (await List.GET(get("/api/governance/vendors"))).json();
		expect(list.data.standard).toMatchObject({ version: 1 });
	});

	it("is the caller's organization's, never another's", async () => {
		await put({ requirements: ["insurance"] });
		inConfig(CFG_B, "user_b");
		const view = await (await Standard.GET(get("/api/governance/vendors/standard"))).json();
		expect(view.data).toMatchObject({ versions: [], draft: null, inForce: { version: null } });
		expect((await act("discard")).status).toBe(404);
	});
});
