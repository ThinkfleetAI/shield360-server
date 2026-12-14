/**
 * @jest-environment node
 *
 * SHIELD: red team is sold on Business and up (security-first pricing). The
 * plan gate refuses starting new work (turning it on, adding or verifying a
 * host, creating, claiming, analyzing or fixing a run) with 402, before
 * anything is written; it never refuses stopping a run, the kill switch,
 * turning it off, the reads or a run's status, so a plan change never leaves
 * attack traffic nobody may stop. Self-hosted (no provider): never refused.
 */
import { createRedTeamDb } from "../../../../../test-support/red-team";

const fake = createRedTeamDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}`, decryptValue: (v: string) => v.replace(/^enc:/, "") }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/red-team/context", () => ({
	redTeamContext: jest.fn(async () => ({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", userId: "u_a", via: "session" })),
	scopeOf: (c: { organisationId: string; projectId: string; databaseConfigId: string }) => ({ organisationId: c.organisationId, projectId: c.projectId, databaseConfigId: c.databaseConfigId }),
}));
jest.mock("@/lib/red-team/verify", () => ({
	...jest.requireActual("@/lib/red-team/verify"),
	defaultVerifyDeps: jest.fn(async () => ({ resolveTxt: async () => [], lookup: async () => ["93.184.216.34"], fetchFile: async () => "", enrolled: async () => false, now: () => new Date() })),
}));

// The fixes route's rules engine save: never reached when refused.
jest.mock("@/lib/security/rules/http", () => ({ rulesCaller: jest.fn(async () => [Response.json({}, { status: 418 }), null]), commitRuleSet: jest.fn() }));

import { currentPrincipal } from "@/lib/rbac/permissions";
import { recordAuditEvent } from "@/lib/audit/route";
import { ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN } from "@/constants/route";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import * as rootRoute from "@/app/api/red-team/route";
import * as settingsRoute from "@/app/api/red-team/settings/route";
import * as killRoute from "@/app/api/red-team/kill/route";
import * as targetsRoute from "@/app/api/red-team/targets/route";
import * as runsRoute from "@/app/api/red-team/runs/route";
import * as stopRoute from "@/app/api/red-team/runs/[id]/stop/route";
import * as claimRoute from "@/app/api/red-team/runner/[id]/claim/route";
import * as reportsRoute from "@/app/api/red-team/runner/[id]/reports/route";
import * as statusRoute from "@/app/api/red-team/runner/[id]/status/route";
import * as verifyRoute from "@/app/api/red-team/targets/[id]/verify/route";
import * as analyzeRoute from "@/app/api/red-team/runs/[id]/analyze/route";
import * as fixesRoute from "@/app/api/red-team/runs/[id]/fixes/route";
import { useEntitlementProvider as setEntitlementProvider } from "@/lib/rbac/entitlements";
import { RED_TEAM_FEATURE } from "@/lib/red-team/plan-gate";

function as(permissions: string[]) {
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
}

function request(url: string, options: { method?: string; body?: unknown; raw?: string } = {}): Request {
	return {
		url: `http://localhost${url}`,
		method: options.method || "GET",
		headers: new Headers(),
		json: async () => {
			if (options.raw !== undefined) return JSON.parse(options.raw);
			if (options.body === undefined) throw new SyntaxError("Unexpected end of JSON input");
			return options.body;
		},
		clone() {
			return this;
		},
	} as unknown as Request;
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const ALL = ["red_team.read", "red_team.manage", "red_team.run"];

beforeEach(() => {
	fake.reset();
	jest.clearAllMocks();
});


const asked: string[] = [];
const plan = (includesRedTeam: boolean) =>
	setEntitlementProvider({
		includes: async (featureId: string) => {
			asked.push(featureId);
			return featureId !== RED_TEAM_FEATURE || includesRedTeam;
		},
	});

beforeEach(() => {
	fake.reset();
	jest.clearAllMocks();
	asked.length = 0;
	as(ALL);
});
afterAll(() => setEntitlementProvider(null));

describe("a plan without red team", () => {
	beforeEach(() => plan(false));

	it.each([
		["turning it on", () => settingsRoute.PUT(request("/api/red-team/settings", { method: "PUT", body: { enabled: true } }))],
		["adding a host", () => targetsRoute.POST(request("/api/red-team/targets", { method: "POST", body: { host: "app.example.com" } }))],
		["verifying a host", () => verifyRoute.POST(request("/api/red-team/targets/cabcdefgh12/verify", { method: "POST", body: { method: "dns" } }), params("cabcdefgh12"))],
		["creating a run", () => runsRoute.POST(request("/api/red-team/runs", { method: "POST", body: { targetId: "cabcdefgh12" } }))],
		["claiming a run", () => claimRoute.POST(request("/api/red-team/runner/cabcdefgh12/claim", { method: "POST" }), params("cabcdefgh12"))],
		["analyzing a run", () => analyzeRoute.POST(request("/api/red-team/runs/cabcdefgh12/analyze", { method: "POST" }), params("cabcdefgh12"))],
		["fixing a run", () => fixesRoute.POST(request("/api/red-team/runs/cabcdefgh12/fixes", { method: "POST", body: { scenarioId: "sqli-basic" } }), params("cabcdefgh12"))],
	])("refuses %s with 402 and writes nothing", async (_n, call) => {
		const res = await call();
		expect(res.status).toBe(402);
		expect(await res.json()).toMatchObject({ feature: RED_TEAM_FEATURE, upgrade: true });
		expect(asked).toContain(RED_TEAM_FEATURE);
		expect(fake.tables.redTeamSettings).toHaveLength(0);
		expect(fake.tables.redTeamTarget).toHaveLength(0);
	});

	it.each([
		["turning it off", () => settingsRoute.PUT(request("/api/red-team/settings", { method: "PUT", body: { enabled: false } }))],
		["the kill switch", () => killRoute.POST(request("/api/red-team/kill", { method: "POST" }))],
		["stopping a run", () => stopRoute.POST(request("/api/red-team/runs/cabcdefgh12/stop", { method: "POST" }), params("cabcdefgh12"))],
		["the overview", () => rootRoute.GET(request("/api/red-team"))],
		["a run's status", () => statusRoute.GET(request("/api/red-team/runner/cabcdefgh12/status"), params("cabcdefgh12"))],
		["a run's reports", () => reportsRoute.POST(request("/api/red-team/runner/cabcdefgh12/reports", { method: "POST", body: { reports: [] } }), params("cabcdefgh12"))],
	])("never refuses %s", async (_n, call) => {
		expect((await call()).status).not.toBe(402);
		expect(asked).not.toContain(RED_TEAM_FEATURE);
	});

	it("checks the input and the permission first: malformed JSON is still 400, a missing permission still 403", async () => {
		expect((await runsRoute.POST(request("/api/red-team/runs", { method: "POST", raw: "[" }))).status).toBe(400);
		as(ALL.filter((p) => p !== "red_team.run"));
		expect((await runsRoute.POST(request("/api/red-team/runs", { method: "POST", body: {} }))).status).toBe(403);
	});
});

describe("a plan with red team (Business and up)", () => {
	it("turns it on and adds a host", async () => {
		plan(true);
		expect((await settingsRoute.PUT(request("/api/red-team/settings", { method: "PUT", body: { enabled: true } }))).status).toBe(200);
		expect((await targetsRoute.POST(request("/api/red-team/targets", { method: "POST", body: { host: "app.example.com" } }))).status).toBe(201);
		expect(asked.filter((f) => f === RED_TEAM_FEATURE)).toHaveLength(2);
	});
});

describe("self-hosted (no subscription provider)", () => {
	it("is never refused", async () => {
		setEntitlementProvider(null);
		expect((await settingsRoute.PUT(request("/api/red-team/settings", { method: "PUT", body: { enabled: true } }))).status).toBe(200);
	});
});
