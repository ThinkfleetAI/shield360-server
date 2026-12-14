/**
 * @jest-environment node
 *
 * SHIELD: runtime protection (RASP) — the old custom rules route. Since the
 * security rules engine the rules are the rule set's: reading (Data
 * protection) moves any left in the old table into the rule set first and
 * answers them in the old shape, never manageable here; every write is a 409
 * "managed by the rules engine" that changes nothing.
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
		raspCustomRule: { findMany: jest.fn(), count: jest.fn(async () => 0), deleteMany: jest.fn(), createMany: jest.fn() },
		edgeSettings: { findUnique: jest.fn(async () => null) },
		securityRuleSetVersion: { findFirst: jest.fn(async () => null) },
		$transaction: jest.fn(),
	},
}));

import * as Rules from "@/app/api/app-security/rasp/rules/route";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";

const m = getMessage();
const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);

const get = () => Rules.GET(new Request("http://localhost/api/app-security/rasp/rules"));
const put = (body: unknown) =>
	Rules.PUT(new Request("http://localhost/api/app-security/rasp/rules", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

const RULE = { id: "admin", name: "Admin from outside", expression: 'request.path.startsWith("/admin") && !request.ip.inCidr("10.0.0.0/8")', action: "block", enabled: true, apps: ["orders-api"] };
const row = (over: Record<string, unknown> = {}) => ({ ruleId: "old", name: "Old", expression: "true", action: "monitor", enabled: true, apps: [], position: 0, updatedAt: new Date("2026-10-29T00:00:00Z"), createdAt: new Date(), ...over });

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	(prisma.raspCustomRule.findMany as jest.Mock).mockResolvedValue([]);
});

describe("GET /api/app-security/rasp/rules", () => {
	it("needs Data protection", async () => {
		as(null);
		expect((await get()).status).toBe(401);
		as(["metrics.read"]);
		expect((await get()).status).toBe(403);
	});

	it("answers the rule set's RASP expression rules in the old shape, then any not imported yet; never manageable here", async () => {
		(prisma.securityRuleSetVersion.findFirst as jest.Mock).mockResolvedValue({
			id: "v1",
			version: 1,
			hash: "h",
			appRoutes: {},
			createdAt: new Date("2026-11-01T00:00:00Z"),
			changedByUserId: null,
			rules: { rules: [{ id: "admin", name: RULE.name, threat: { kind: "rasp_expression", expression: RULE.expression, raspId: "admin" }, target: { apps: ["orders-api"] }, action: { type: "block" }, enforcedAt: "rasp" }], groups: {} },
		});
		(prisma.raspCustomRule.findMany as jest.Mock).mockResolvedValue([row(), row({ ruleId: "second", name: "Second", expression: "nope" })]);
		as(MANAGE);
		const res = await get();
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toEqual({
			rules: [RULE, { id: "old", name: "Old", expression: "true", action: "monitor", enabled: true, apps: [] }],
			updatedAt: "2026-11-01T00:00:00.000Z",
			canManage: false,
			managedBy: "rules_engine",
			rulesPath: "/security/rules",
		});
	});

	it("refuses a config of another organization's project", async () => {
		as(MANAGE);
		(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_b"]);
		expect((await get()).status).toBe(403);
		expect(prisma.raspCustomRule.findMany).not.toHaveBeenCalled();
	});
});

describe("PUT /api/app-security/rasp/rules", () => {
	it("needs policies.manage, checked on the server", async () => {
		as(null);
		expect((await put({ rules: [RULE] })).status).toBe(401);
		as(READ);
		expect((await put({ rules: [RULE] })).status).toBe(403);
	});

	it.each([["a valid list", { rules: [RULE] }], ["an empty list", { rules: [] }], ["malformed JSON", "{not json"]])("refuses %s with 409: the rules engine manages them, and nothing is written", async (_name, body) => {
		as(MANAGE);
		const res = await put(body);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ err: m.SR_MANAGED_BY_ENGINE, code: "managed_by_rules_engine", rulesPath: "/security/rules" });
		expect(prisma.$transaction).not.toHaveBeenCalled();
		expect(prisma.raspCustomRule.deleteMany).not.toHaveBeenCalled();
		expect(prisma.raspCustomRule.createMany).not.toHaveBeenCalled();
	});
});
