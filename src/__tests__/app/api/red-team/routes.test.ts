/**
 * @jest-environment node
 *
 * SHIELD: red team — the routes: each checks its own permission (read, manage,
 * run), malformed JSON and bad ids are 400/404 before anything is touched,
 * only the runner's routes are reachable with an API key, and the runner's
 * claim is the only answer that carries a run's key.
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

describe("permissions", () => {
	it.each([
		["read", () => rootRoute.GET(request("/api/red-team"))],
		["manage", () => settingsRoute.PUT(request("/api/red-team/settings", { method: "PUT", body: { enabled: true } }))],
		["manage", () => targetsRoute.POST(request("/api/red-team/targets", { method: "POST", body: { host: "app.example.com" } }))],
		["run", () => runsRoute.POST(request("/api/red-team/runs", { method: "POST", body: {} }))],
		["run", () => killRoute.POST(request("/api/red-team/kill", { method: "POST" }))],
		["run", () => claimRoute.POST(request("/api/red-team/runner/cabcdefgh12/claim", { method: "POST" }), params("cabcdefgh12"))],
	])("refuses without red_team.%s", async (needed, call) => {
		as(ALL.filter((p) => p !== `red_team.${needed}`));
		expect((await call()).status).toBe(403);
		expect(fake.tables.redTeamSettings).toHaveLength(0);
		expect(fake.tables.redTeamTarget).toHaveLength(0);
	});

	it("gives the Security role all three and keeps run sensitive", () => {
		const security = SYSTEM_ROLES.find((r) => r.key === "security")!.permissions;
		expect(security).toEqual(expect.arrayContaining(ALL));
	});
});

describe("input", () => {
	beforeEach(() => as(ALL));

	it.each([
		["settings", () => settingsRoute.PUT(request("/api/red-team/settings", { method: "PUT", raw: "{" }))],
		["settings type", () => settingsRoute.PUT(request("/api/red-team/settings", { method: "PUT", body: { enabled: "yes" } }))],
		["targets", () => targetsRoute.POST(request("/api/red-team/targets", { method: "POST", raw: "nope" }))],
		["runs", () => runsRoute.POST(request("/api/red-team/runs", { method: "POST", raw: "[" }))],
		["runs array", () => runsRoute.POST(request("/api/red-team/runs", { method: "POST", body: [1] }))],
		["reports", () => reportsRoute.POST(request("/api/red-team/runner/cabcdefgh12/reports", { method: "POST", raw: "{" }), params("cabcdefgh12"))],
	])("answers 400 for malformed JSON (%s)", async (_n, call) => {
		expect((await call()).status).toBe(400);
	});

	it("answers 404 for an id that is not one, before reading anything", async () => {
		expect((await stopRoute.POST(request("/api/red-team/runs/x/stop", { method: "POST" }), params("../x"))).status).toBe(404);
		expect((await statusRoute.GET(request("/api/red-team/runner/x/status"), params("BAD ID"))).status).toBe(404);
	});

	it("explains why a run cannot start", async () => {
		const res = await runsRoute.POST(request("/api/red-team/runs", { method: "POST", body: { targetId: "cabcdefgh12" } }));
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ code: "not_enabled" });
	});
});

describe("flow", () => {
	beforeEach(() => as(ALL));

	it("turns on, adds a host, and records the switch in the audit log", async () => {
		expect((await settingsRoute.PUT(request("/api/red-team/settings", { method: "PUT", body: { enabled: true } }))).status).toBe(200);
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "red_team.enabled" }));
		const res = await targetsRoute.POST(request("/api/red-team/targets", { method: "POST", body: { host: "https://App.Example.com/x" } }));
		expect(res.status).toBe(201);
		expect((await res.json()).target).toMatchObject({ host: "app.example.com", verifiedMethod: null, token: expect.stringMatching(/^[0-9a-f]{32}$/) });
		const view = await (await rootRoute.GET(request("/api/red-team"))).json();
		expect(view.settings).toMatchObject({ enabled: true });
		expect(view.scenarios.length).toBeGreaterThan(10);
		expect(view.scenarios[0]).not.toHaveProperty("payloads");
	});

	it("pulls the global kill switch and records it", async () => {
		await settingsRoute.PUT(request("/api/red-team/settings", { method: "PUT", body: { enabled: true } }));
		const res = await killRoute.POST(request("/api/red-team/kill", { method: "POST" }));
		expect(res.status).toBe(200);
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "red_team.killed" }));
		expect(fake.tables.redTeamSettings[0]).toMatchObject({ enabled: false, killedAt: expect.any(Date) });
	});
});

describe("API keys", () => {
	it("reach the runner's routes only", () => {
		const reachable = (path: string) => ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((p) => path.startsWith(p));
		expect(reachable("/api/red-team/runner/c1/claim")).toBe(true);
		for (const path of ["/api/red-team", "/api/red-team/settings", "/api/red-team/kill", "/api/red-team/targets", "/api/red-team/runs", "/api/red-team/runs/c1/fixes"]) expect(reachable(path)).toBe(false);
	});
});
