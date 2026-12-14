/**
 * @jest-environment node
 *
 * SHIELD: passive IAST — Detections → Vulnerabilities routes. Reading needs
 * Data protection; changing a status needs policies.manage, checked on the
 * server. The environment is the caller's current one and must belong to
 * their organization (another project's config is refused); malformed JSON
 * and bad fields are 400 and write nothing; a fingerprint this environment
 * never reported is 404; every change is audited with before and after.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: app identity — the names an app goes by, from the caller's own environment.
jest.mock("@/lib/security/app-aliases-read", () => ({
	resolveAppAliases: jest.fn(async (_tenant: string, app: string) => ({ app, names: [app, "orders"], routes: ["orders-route"], sharedNames: [], sharedRoutes: [] })),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		raspVulnerabilityStatus: { findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn() },
	},
}));

import { GET, PUT } from "@/app/api/app-security/rasp/vulnerabilities/route";
import { recordAuditEvent } from "@/lib/audit/route";
import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveAppAliases } from "@/lib/security/app-aliases-read";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const FP = "da11ad3b5371d315b296e0052f8148ae";
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
const query = intelligenceDataCollector as jest.Mock;

const get = (qs = "") => GET(new Request(`http://localhost/api/app-security/rasp/vulnerabilities${qs}`));
const put = (body: unknown) =>
	PUT(
		new Request("http://localhost/api/app-security/rasp/vulnerabilities", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } })
	);

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	query.mockResolvedValue({ data: [{ found: 1 }], err: null });
	(prisma.raspVulnerabilityStatus.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.raspVulnerabilityStatus.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.raspVulnerabilityStatus.upsert as jest.Mock).mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, updatedAt: new Date("2026-10-30T00:00:00Z") }));
});

describe("GET /api/app-security/rasp/vulnerabilities", () => {
	it("lists the caller's own environment's findings with canManage", async () => {
		as(READ);
		query.mockResolvedValue({ data: [{ fingerprint: FP, rule: "vuln.sql_concat", sink: "pg.query", input_key: "query.id", route: "/api/orders/:id", apps: ["orders-api"], last_seen: "2026-10-29 10:00:00.000", count: 3 }], err: null });
		const res = await get("?app=orders-api");
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.canManage).toBe(false);
		expect(body.data.vulnerabilities[0]).toMatchObject({ fingerprint: FP, status: "open", count: 3 });
		expect(query.mock.calls[0][0].query).toContain(tenantPredicate("cfg_a"));
		expect(query.mock.calls[0][2]).toBe("cfg_a");
		// SHIELD: app identity — every name the app goes by, bound as one array parameter.
		expect(resolveAppAliases).toHaveBeenCalledWith("cfg_a", "orders-api");
		expect(query.mock.calls[0][0].query).toContain("has({apps:Array(String)}, app)");
		expect(query.mock.calls[0][0].query_params).toEqual({ apps: ["orders-api", "orders"] });
	});

	it("refuses another organization's project", async () => {
		as(READ, "org_b");
		expect((await get()).status).toBe(403);
		expect(query).not.toHaveBeenCalled();
	});

	it("refuses a caller without a session", async () => {
		as(null);
		expect((await get()).status).toBe(401);
	});

	it("answers 400 to a window over 400 days", async () => {
		as(READ);
		expect((await get("?start=2020-01-01T00:00:00Z&end=2026-10-30T00:00:00Z")).status).toBe(400);
	});
});

describe("PUT /api/app-security/rasp/vulnerabilities", () => {
	it("needs policies.manage", async () => {
		as(READ);
		expect((await put({ fingerprint: FP, status: "fixed" })).status).toBe(403);
		expect(prisma.raspVulnerabilityStatus.upsert).not.toHaveBeenCalled();
	});

	it("answers 400 to malformed JSON and writes nothing", async () => {
		as(MANAGE);
		expect((await put("{not json")).status).toBe(400);
		expect(prisma.raspVulnerabilityStatus.upsert).not.toHaveBeenCalled();
	});

	it.each([
		["a bad fingerprint", { fingerprint: "../x", status: "fixed" }],
		["an unknown status", { fingerprint: FP, status: "wontfix" }],
		["a long note", { fingerprint: FP, status: "fixed", note: "x".repeat(501) }],
	])("answers 400 to %s", async (_label, body) => {
		as(MANAGE);
		expect((await put(body)).status).toBe(400);
		expect(prisma.raspVulnerabilityStatus.upsert).not.toHaveBeenCalled();
	});

	it("refuses another organization's project", async () => {
		as(MANAGE, "org_b");
		expect((await put({ fingerprint: FP, status: "fixed" })).status).toBe(403);
		expect(prisma.raspVulnerabilityStatus.upsert).not.toHaveBeenCalled();
	});

	it("answers 404 to a fingerprint this environment never reported", async () => {
		as(MANAGE);
		query.mockResolvedValue({ data: [], err: null });
		expect((await put({ fingerprint: FP, status: "fixed" })).status).toBe(404);
		expect(query.mock.calls[0][0].query_params).toEqual({ fingerprint: FP });
		expect(query.mock.calls[0][0].query).toContain(tenantPredicate("cfg_a"));
		expect(prisma.raspVulnerabilityStatus.upsert).not.toHaveBeenCalled();
	});

	it("saves in the caller's own environment and audits before and after", async () => {
		as(MANAGE);
		(prisma.raspVulnerabilityStatus.findUnique as jest.Mock).mockResolvedValue({ status: "open", note: null, updatedAt: new Date("2026-10-01T00:00:00Z") });
		const res = await put({ fingerprint: FP, status: "accepted_risk", note: "Admin-only route", databaseConfigId: "cfg_b" });
		expect(res.status).toBe(200);
		const call = (prisma.raspVulnerabilityStatus.upsert as jest.Mock).mock.calls[0][0];
		expect(call.where).toEqual({ databaseConfigId_fingerprint: { databaseConfigId: "cfg_a", fingerprint: FP } });
		expect(call.create).toMatchObject({ databaseConfigId: "cfg_a", fingerprint: FP, status: "accepted_risk", note: "Admin-only route", updatedByUserId: "u1" });
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "rasp.vulnerability.status",
				targetId: FP,
				metadata: expect.objectContaining({ tenantId: "cfg_a", before: expect.objectContaining({ status: "open" }), after: expect.objectContaining({ status: "accepted_risk" }) }),
			})
		);
	});
});
