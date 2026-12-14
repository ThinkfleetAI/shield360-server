/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — the WAF tuning routes: suggestions and replay read
 * with collector.read, for the session's own environment only; malformed
 * input is a 400; and neither route ever writes a rule set, a block or a
 * setting (proposals are drafts a person saves through PUT /api/security/rules).
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of [
		"securityRuleSetVersion",
		"edgeSettings",
		"raspSetting",
		"raspCustomRule",
		"raspEnvironmentDefaults",
		"responseRule",
		"edgeInstance",
		"collectorDevice",
		"policyChangeControl",
		"pendingPolicyChange",
		"auditEvent",
		"user",
	]) {
		mockDb[name] = model(name, {
			defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }),
			unique: name === "securityRuleSetVersion" ? [["databaseConfigId", "version"]] : name === "policyChangeControl" ? [["organisationId"]] : [],
		});
	}
	mockDb.auditEvent.findMany = async () => [{ ip: "198.51.100.77" }];
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id as string] ?? null,
	};
	mockDb.$transaction = async (fn: (tx: unknown) => unknown) => fn(mockDb);
	mockDb.$queryRaw = async () => [];
	mockDb.responseAction = model("responseAction", { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
const requirePermission = jest.fn();
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (permission: string, handler: (r: Request, c: unknown) => Promise<Response>) => async (r: Request, c: unknown) => {
		const denied = await requirePermission(permission, r);
		return denied ?? handler(r, c);
	},
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
const principal = { kind: "user", userId: "user_admin", organisationId: "org_a", roleKey: "admin", permissions: ["*"] as string[] };
const mockPermissions = { currentPrincipal: jest.fn(async () => principal), allows: jest.fn((grants: string[], wanted: string) => grants.includes("*") || grants.includes(wanted)) };
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => (mockPermissions.currentPrincipal as any)(...a),
	allows: (...a: unknown[]) => (mockPermissions.allows as any)(...a),
	allowsOrganisationWide: (p: { permissions: string[] }, w: string) => (mockPermissions.allows as any)(p.permissions, w),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async () => "org_a"),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/security/runtime-events/read", () => ({ readEdgeAppActivity: jest.fn(async () => [{ route: "api", app: "base316-api", blocked: 0, monitored: 0, mode: "", modeAt: null, lastSeen: null }]) }));
const mockCollector = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[], err: null }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockCollector(...a) }));
const mockTraces = jest.fn(async (..._a: unknown[]) => ({ data: [{ h0: 7 }] as unknown[], err: null }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: async () => ({ table: "otel_traces", where: "1 = 1" }), queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Proposals from "@/app/api/security/rules/proposals/route";
import * as Replay from "@/app/api/security/rules/replay/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { clearProposalCache } from "@/lib/security/waf-tuning/service";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/security/rules";
type Handler = (r: Request, c: unknown) => Promise<Response>;
const req = (method: string, path = "", body?: unknown) => new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const call = (h: unknown, r: Request) => (h as Handler)(r, { params: {} });
const RULE = { id: "r1", name: "Block SQL injection", threat: { kind: "attack", category: "sql_injection" }, source: { kind: "any" }, action: { type: "block" } };
const writes = () => ["securityRuleSetVersion", "raspSetting", "responseAction", "edgeSettings"].reduce((n, k) => n + (mockDb[k].rows?.length ?? 0), 0);

beforeEach(() => {
	resetDb();
	clearProposalCache();
	jest.clearAllMocks();
	requirePermission.mockResolvedValue(null);
	principal.permissions = ["*"];
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_a" }]);
	mockTraces.mockResolvedValue({ data: [{ matched: 10, attacks: 9, realUsers: 1, realUserRequests: 1, samples: [] }], err: null });
});

it("reads with collector.read and refuses a caller without it", async () => {
	await call(Proposals.GET, req("GET", "/proposals"));
	expect(requirePermission).toHaveBeenLastCalledWith("collector.read", expect.anything());
	await call(Replay.POST, req("POST", "/replay", { rule: RULE }));
	expect(requirePermission).toHaveBeenLastCalledWith("collector.read", expect.anything());
	requirePermission.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
	expect((await call(Proposals.GET, req("GET", "/proposals"))).status).toBe(403);
});

it("refuses an environment of another organization", async () => {
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_b" }]);
	expect((await call(Proposals.GET, req("GET", "/proposals"))).status).toBe(403);
	expect((await call(Replay.POST, req("POST", "/replay", { rule: RULE }))).status).toBe(403);
});

it("refuses malformed JSON and invalid rules with 400", async () => {
	expect((await call(Replay.POST, req("POST", "/replay", "{nope"))).status).toBe(400);
	expect((await call(Replay.POST, req("POST", "/replay", { rule: { ...RULE, action: { type: "explode" } } }))).status).toBe(400);
	expect((await call(Replay.POST, req("POST", "/replay", { rule: { ...RULE, threat: { kind: "managed_rule", ruleId: 123456789 }, action: { type: "disable" } } }))).status).toBe(400);
});

it("replays in plain words and writes nothing", async () => {
	const res = await call(Replay.POST, req("POST", "/replay", { rule: RULE }));
	expect(res.status).toBe(200);
	const body = JSON.parse(await res.text());
	expect(body.replay.sentence).toContain("would have blocked 9 requests that look like attacks and 1 likely real user");
	const list = await call(Proposals.GET, req("GET", "/proposals"));
	expect(list.status).toBe(200);
	expect(writes()).toBe(0);
});
