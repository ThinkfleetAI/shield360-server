/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — the missed-threat thresholds API: reading needs
 * collector.read, changing needs collector.manage; always the caller's own
 * environment (never one the request names); malformed JSON and values
 * outside their bounds are 400 before anything is written; saves audited.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockGet = jest.fn(async (_db: string) => ({ thresholds: { stored: true }, updatedAt: null }));
const mockSave = jest.fn(async (_t: unknown, thresholds: unknown, _u: string) => ({ thresholds, updatedAt: "2026-11-20T12:00:00.000Z" }));
jest.mock("@/lib/security/missed-threats/scan", () => ({ getMissedThreatThresholds: (db: string) => mockGet(db), saveMissedThreatThresholds: (t: unknown, th: unknown, u: string) => mockSave(t, th, u) }));
const mockAudit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: (...a: unknown[]) => mockAudit(...a) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: async ({ where }: { where: { id: string } }) => ({ db_a: { projectId: "p_a", project: { organisationId: "org_a" } }, db_b: { projectId: "p_b", project: { organisationId: "org_b" } } })[where.id] ?? null },
		user: { findUnique: async () => ({ email: "a@acme.test" }) },
	},
}));

class FullResponse {
	status: number;
	private body: unknown;
	headers = new Headers();
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

import * as Route from "@/app/api/security/missed-threats/settings/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { DEFAULT_THRESHOLDS } from "@/lib/security/missed-threats/settings";

const as = (permissions: string[] | null, tenant = "db_a") => {
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, tenant]);
};
const url = "http://localhost/api/security/missed-threats/settings?databaseConfigId=db_b";
const put = (body: unknown, raw?: string) => new Request(url, { method: "PUT", body: raw ?? JSON.stringify(body), headers: { "content-type": "application/json" } });

beforeEach(() => jest.clearAllMocks());

it("GET needs collector.read, answers for the caller's own environment, and says whether they may change it", async () => {
	as(null);
	expect((await Route.GET(new Request(url))).status).toBe(401);
	as(["logs.read"]);
	expect((await Route.GET(new Request(url))).status).toBe(403);
	as(["collector.read"]);
	const res = await Route.GET(new Request(url));
	expect(res.status).toBe(200);
	expect(await res.json()).toMatchObject({ canManage: false });
	expect(mockGet).toHaveBeenCalledWith("db_a");
	as(["collector.read", "collector.manage"]);
	expect(await (await Route.GET(new Request(url))).json()).toMatchObject({ canManage: true });
	as(["collector.read"], "db_b");
	expect((await Route.GET(new Request(url))).status).toBe(403);
});

it("PUT needs collector.manage and never writes for another organization's environment", async () => {
	as(["collector.read"]);
	expect((await Route.PUT(put({ thresholds: {} }))).status).toBe(403);
	as(["collector.read", "collector.manage"], "db_b");
	expect((await Route.PUT(put({ thresholds: {} }))).status).toBe(403);
	expect(mockSave).not.toHaveBeenCalled();
});

it("PUT refuses malformed JSON and out-of-bounds values with 400 before writing", async () => {
	as(["collector.read", "collector.manage"]);
	expect((await Route.PUT(put(null, "{"))).status).toBe(400);
	const res = await Route.PUT(put({ thresholds: { route_drift: { minErrors: 0 } } }));
	expect(res.status).toBe(400);
	expect(await res.json()).toMatchObject({ field: "route_drift.minErrors" });
	expect((await Route.PUT(put({ thresholds: { made_up: {} } }))).status).toBe(400);
	expect(mockSave).not.toHaveBeenCalled();
	expect(mockAudit).not.toHaveBeenCalled();
});

it("PUT saves for the caller's environment and audits what changed", async () => {
	as(["collector.read", "collector.manage"]);
	const res = await Route.PUT(put({ thresholds: { new_endpoint: { minRequests: 5 } } }));
	expect(res.status).toBe(200);
	expect(mockSave).toHaveBeenCalledWith({ organisationId: "org_a", databaseConfigId: "db_a" }, { ...DEFAULT_THRESHOLDS, new_endpoint: { minRequests: 5 } }, "u");
	expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "security.missed_threats.thresholds.update", targetType: "database_config", targetId: "db_a", metadata: { changed: JSON.stringify({ new_endpoint: { minRequests: 5 } }) } }));
});
