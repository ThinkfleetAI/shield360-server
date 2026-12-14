/**
 * @jest-environment node
 *
 * SHIELD: RASP environment defaults — reading them needs Data protection,
 * changing them or switching every app over needs policies.manage; malformed
 * JSON and bad modes are 400 and write nothing; changes are audited.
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
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		raspSetting: { findMany: jest.fn(), updateMany: jest.fn() },
		raspEnvironmentDefaults: { findUnique: jest.fn(), upsert: jest.fn() },
	},
}));

import * as Defaults from "@/app/api/app-security/rasp/defaults/route";
import { POST as FOLLOW_ALL } from "@/app/api/app-security/rasp/defaults/follow-all/route";
import { recordAuditEvent } from "@/lib/audit/route";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
const put = (body: unknown) =>
	Defaults.PUT(new Request("http://localhost/api/app-security/rasp/defaults", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));
const followAll = () => FOLLOW_ALL(new Request("http://localhost/api/app-security/rasp/defaults/follow-all", { method: "POST" }));
const rasp = prisma as unknown as {
	raspSetting: { findMany: jest.Mock; updateMany: jest.Mock };
	raspEnvironmentDefaults: { findUnique: jest.Mock; upsert: jest.Mock };
	databaseConfig: { findUnique: jest.Mock };
};

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	rasp.databaseConfig.findUnique.mockResolvedValue({ projectId: "proj_a", project: { organisationId: "org_a" } });
	rasp.raspEnvironmentDefaults.findUnique.mockResolvedValue(null);
	rasp.raspEnvironmentDefaults.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, updatedAt: new Date() }));
	rasp.raspSetting.findMany.mockImplementation(async ({ where }: { where: { followDefaults?: boolean } }) =>
		where.followDefaults === false
			? [{ app: "billing" }]
			: [
					{ app: "billing", followDefaults: false, attacks: {} },
					{ app: "orders", followDefaults: true, attacks: { sql_injection: "block" } },
				]
	);
	rasp.raspSetting.updateMany.mockResolvedValue({ count: 1 });
});

describe("GET /api/app-security/rasp/defaults", () => {
	it("needs Data protection, and answers the built-in defaults with which apps do not follow them", async () => {
		as(null);
		expect((await Defaults.GET(new Request("http://localhost/api/app-security/rasp/defaults"))).status).toBe(401);
		as(READ);
		const res = await Defaults.GET(new Request("http://localhost/api/app-security/rasp/defaults"));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toMatchObject({ defaults: { mode: "monitor", attacks: {}, iast: false }, saved: false, own: ["billing"], overrides: [{ app: "orders", attacks: ["sql_injection"] }], canManage: false });
	});
});

describe("PUT /api/app-security/rasp/defaults", () => {
	it("needs policies.manage and writes nothing otherwise", async () => {
		as(READ);
		expect((await put({ mode: "block" })).status).toBe(403);
		expect(rasp.raspEnvironmentDefaults.upsert).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and bad modes with 400", async () => {
		as(MANAGE);
		expect((await put("{nope")).status).toBe(400);
		expect((await put({ mode: "off" })).status).toBe(400);
		expect((await put({ attacks: { xss: "block" } })).status).toBe(400);
		expect(rasp.raspEnvironmentDefaults.upsert).not.toHaveBeenCalled();
	});

	it("saves the defaults for the caller's environment and audits them", async () => {
		as(MANAGE);
		const res = await put({ mode: "block", attacks: { ssrf: "off" }, iast: true });
		expect(res.status).toBe(200);
		expect(rasp.raspEnvironmentDefaults.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "cfg_a" }, create: expect.objectContaining({ databaseConfigId: "cfg_a", mode: "block", iast: true }) }));
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "rasp.defaults.update", targetId: "cfg_a", metadata: expect.objectContaining({ before: null, after: { mode: "block", attacks: { ssrf: "off" }, iast: true } }) }));
	});
});

describe("POST /api/app-security/rasp/defaults/follow-all", () => {
	it("needs policies.manage", async () => {
		as(READ);
		expect((await followAll()).status).toBe(403);
		expect(rasp.raspSetting.updateMany).not.toHaveBeenCalled();
	});

	it("switches the environment's apps on their own settings, and audits which", async () => {
		as(MANAGE);
		const res = await followAll();
		expect(res.status).toBe(200);
		expect((await res.json()).data).toEqual({ switched: ["billing"] });
		expect(rasp.raspSetting.updateMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg_a", followDefaults: false }, data: { followDefaults: true, updatedByUserId: "u1" } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "rasp.defaults.follow_all", metadata: { count: 1, apps: "billing", unlisted: 0 } }));
	});
});
