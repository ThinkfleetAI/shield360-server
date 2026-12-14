/**
 * @jest-environment node
 *
 * SHIELD: collector protection — the settings route. Reading needs
 * policies.read, changing needs policies.manage (checked on the server); the
 * environment is the caller's current one and must belong to their
 * organization; malformed JSON and invalid rules or decoy settings are 400 and
 * write nothing; every change is audited with expressions as hashes.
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
		collectorProtection: { findUnique: jest.fn(), upsert: jest.fn(async () => ({})) },
	},
}));

import { createHash } from "crypto";
import * as Route from "@/app/api/collector/protection/route";
import { safeMetadata } from "@/lib/audit/record";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";

const m = getMessage();
const READ = ["policies.read"];
const MANAGE = ["policies.read", "policies.manage"];
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);

const URL = "http://localhost/api/collector/protection";
const get = () => Route.GET(new Request(URL));
const put = (body: unknown) => Route.PUT(new Request(URL, { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

const SECRET_LITERAL = "sk_live_do_not_log_me";
const RULE = { id: "no-prod-deletes", name: "No prod deletes", context: "agent_tool", expression: `tool.command.contains("${SECRET_LITERAL}")`, action: "block", enabled: true };
const CANARY = { enabled: true, presets: ["aws_credentials"], envPaths: ["projects/legacy/.env"] };
const BODY = { rules: [RULE], canary: CANARY };

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	(prisma.collectorProtection.findUnique as jest.Mock).mockResolvedValue(null);
});

describe("GET /api/collector/protection", () => {
	it("needs policies.read", async () => {
		as(null);
		expect((await get()).status).toBe(401);
		as(["metrics.read"]);
		expect((await get()).status).toBe(403);
	});

	it("answers the defaults, then the stored settings, and whether the caller may change them", async () => {
		as(READ);
		let data = (await (await get()).json()).data;
		expect(data).toEqual({ rules: [], canary: { enabled: false, presets: ["aws_credentials", "home_env"], envPaths: [] }, updatedAt: null, canManage: false });
		(prisma.collectorProtection.findUnique as jest.Mock).mockResolvedValue({ rules: [RULE, { ...RULE, id: "bad", expression: "ai.model == 'x'" }], canaryEnabled: true, canaryLocations: CANARY, updatedAt: new Date("2026-10-30T00:00:00Z") });
		as(MANAGE);
		data = (await (await get()).json()).data;
		expect(data).toEqual({ rules: [RULE], canary: CANARY, updatedAt: "2026-10-30T00:00:00.000Z", canManage: true });
		expect(prisma.collectorProtection.findUnique).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg_a" } });
	});

	it("refuses a config of another organization's project", async () => {
		as(MANAGE);
		(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_b"]);
		expect((await get()).status).toBe(403);
		expect(prisma.collectorProtection.findUnique).not.toHaveBeenCalled();
	});
});

describe("PUT /api/collector/protection", () => {
	it("needs policies.manage, checked on the server", async () => {
		as(null);
		expect((await put(BODY)).status).toBe(401);
		as(READ);
		expect((await put(BODY)).status).toBe(403);
		expect(prisma.collectorProtection.upsert).not.toHaveBeenCalled();
	});

	it("answers 400 to malformed JSON and writes nothing", async () => {
		as(MANAGE);
		for (const body of ["{not json", "[]", "null", '"rules"']) expect((await put(body)).status).toBe(400);
		expect(prisma.collectorProtection.upsert).not.toHaveBeenCalled();
	});

	it.each([
		["no rules", { canary: CANARY }, m.COLLECTOR_RULES_NOT_LIST],
		["a field of the other context", { rules: [{ ...RULE, expression: 'ai.provider == "openai"' }], canary: CANARY }, m.COLLECTOR_RULE_INVALID(1, m.RASP_RULE_EXPR_ERROR(m.RASP_RULE_EXPR_ERRORS.unknown_field, 0))],
		["no decoy settings", { rules: [RULE] }, m.CANARY_INVALID],
		["a decoy path outside home", { rules: [RULE], canary: { ...CANARY, envPaths: ["../../.env"] } }, m.CANARY_INVALID_PATH("../../.env")],
	])("answers 400 to %s and writes nothing", async (_name, body, err) => {
		as(MANAGE);
		const res = await put(body);
		expect(res.status).toBe(400);
		expect((await res.json()).err).toBe(err);
		expect(prisma.collectorProtection.upsert).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("refuses a config of another organization's project", async () => {
		as(MANAGE);
		(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_b"]);
		expect((await put(BODY)).status).toBe(403);
		expect(prisma.collectorProtection.upsert).not.toHaveBeenCalled();
	});

	it("stops at the read-only gate", async () => {
		as(MANAGE);
		(refuseWhenReadOnly as jest.Mock).mockResolvedValueOnce(Response.json({ err: "read only" }, { status: 403 }));
		expect((await put(BODY)).status).toBe(403);
		expect(prisma.collectorProtection.upsert).not.toHaveBeenCalled();
	});

	it("saves for the caller's environment, ignoring a config id in the body, and audits without the expression", async () => {
		as(MANAGE);
		const res = await put({ ...BODY, configId: "cfg_b" });
		expect(res.status).toBe(200);
		expect((await res.json()).data).toEqual({ rules: [RULE], canary: CANARY, saved: true });
		const call = (prisma.collectorProtection.upsert as jest.Mock).mock.calls[0][0];
		expect(call.where).toEqual({ databaseConfigId: "cfg_a" });
		expect(call.create).toMatchObject({ databaseConfigId: "cfg_a", rules: [RULE], canaryEnabled: true, canaryLocations: { presets: ["aws_credentials"], envPaths: ["projects/legacy/.env"] }, updatedByUserId: "u1" });
		expect(recordAuditEvent).toHaveBeenCalledTimes(1);
		const event = (recordAuditEvent as jest.Mock).mock.calls[0][0];
		expect(event).toMatchObject({ action: "collector.protection.update", category: "change", targetType: "environment", targetId: "cfg_a" });
		const hash = createHash("sha256").update(RULE.expression).digest("hex");
		expect(event.metadata).toMatchObject({ rulesBefore: 0, rulesAfter: 1, added: "no-prod-deletes", canary: { enabledBefore: false, enabledAfter: true, presets: "aws_credentials", envPaths: 1 } });
		expect(event.metadata.rules["r_no-prod-deletes"]).toBe(`added agent_tool block enabled ${hash}`);
		const stored = JSON.stringify(safeMetadata(event.metadata));
		expect(stored).not.toContain(SECRET_LITERAL);
		expect(stored).not.toContain("projects/legacy");
		expect(stored).toContain(hash);
	});

	it("answers 500 without detail when saving fails", async () => {
		as(MANAGE);
		(prisma.collectorProtection.upsert as jest.Mock).mockRejectedValueOnce(new Error("db down secret"));
		const res = await put(BODY);
		expect(res.status).toBe(500);
		expect((await res.json()).err).toBe(m.COLLECTOR_PROTECTION_SAVE_FAILED);
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});
});
