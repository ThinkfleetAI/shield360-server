/**
 * @jest-environment node
 *
 * SHIELD: attack range — the range routes refuse anything but a range
 * environment before changing or reading anything, check their permissions,
 * answer 400 for malformed input, and only the range routes join the runner's
 * on the API key allow list.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/red-team/context", () => ({
	redTeamContext: jest.fn(async () => ({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_range", userId: "u_a", via: "apiKey" })),
	scopeOf: (c: { organisationId: string; projectId: string; databaseConfigId: string }) => ({ organisationId: c.organisationId, projectId: c.projectId, databaseConfigId: c.databaseConfigId }),
}));
jest.mock("@/lib/red-team/range", () => ({
	...jest.requireActual("@/lib/red-team/range"),
	assertRangeOrganisation: jest.fn(async () => undefined),
	applyRangeLayers: jest.fn(async (_c: unknown, layers: { host: string }) => ({ ...layers, ...jest.requireActual("@/lib/red-team/range").rangeExtras(layers), apps: {} })),
	startRangeRun: jest.fn(async () => ({ runId: "cabcdefgh12", kind: "blackbox", until: "2026-11-20T11:00:00.000Z", key: "k".repeat(64), header: "X-Shield360-Red-Team" })),
	rangeEvidence: jest.fn(async () => ({ evidence: [], unavailable: [] })),
	rangeHostIssues: jest.fn(async () => []),
	rangeDefendEvents: jest.fn(async () => []),
}));

import { currentPrincipal } from "@/lib/rbac/permissions";
import { recordAuditEvent } from "@/lib/audit/route";
import { ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN } from "@/constants/route";
import { applyRangeLayers, rangeEvidence, startRangeRun } from "@/lib/red-team/range";
import * as layersRoute from "@/app/api/red-team/range/layers/route";
import * as runsRoute from "@/app/api/red-team/range/runs/route";
import * as runRoute from "@/app/api/red-team/range/runs/[id]/route";
import * as stopRoute from "@/app/api/red-team/range/runs/[id]/stop/route";
import * as evidenceRoute from "@/app/api/red-team/range/evidence/route";
import * as hostRoute from "@/app/api/red-team/range/host-issues/route";
import * as defendRoute from "@/app/api/red-team/range/defend-events/route";

const ALL = ["red_team.read", "red_team.run", "policies.manage", "collector.manage", "collector.read", "agent_authorization.manage"];

function as(permissions: string[]) {
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "api_key", userId: "u_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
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
const window = { start: "2026-11-20T10:00:00Z", end: "2026-11-20T11:00:00Z" };
const TRACE = "0123456789abcdef0123456789abcdef";

const calls = {
	layers: () => layersRoute.PUT(request("/api/red-team/range/layers", { method: "PUT", body: { round: 4 } })),
	runs: () => runsRoute.POST(request("/api/red-team/range/runs", { method: "POST", body: { kind: "blackbox", host: "range-edge.shield360-range.svc.cluster.local" } })),
	run: () => runRoute.GET(request("/api/red-team/range/runs/cabcdefgh12"), params("cabcdefgh12")),
	stop: () => stopRoute.POST(request("/api/red-team/range/runs/cabcdefgh12/stop", { method: "POST" }), params("cabcdefgh12")),
	evidence: () => evidenceRoute.POST(request("/api/red-team/range/evidence", { method: "POST", body: { ...window, traceIds: [TRACE] } })),
	hosts: () => hostRoute.POST(request("/api/red-team/range/host-issues", { method: "POST", body: window })),
	defend: () => defendRoute.POST(request("/api/red-team/range/defend-events", { method: "POST", body: window })),
};

beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_ATTACK_RANGE_ENVIRONMENTS = "cfg_range";
	as(ALL);
});
afterAll(() => {
	delete process.env.SHIELD360_ATTACK_RANGE_ENVIRONMENTS;
});

describe("range environments only", () => {
	it.each(Object.entries(calls))("%s refuses an environment that is not a range (403 not_range)", async (_name, call) => {
		process.env.SHIELD360_ATTACK_RANGE_ENVIRONMENTS = "cfg_other";
		const res = await call();
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ code: "not_range" });
		expect(applyRangeLayers).not.toHaveBeenCalled();
		expect(startRangeRun).not.toHaveBeenCalled();
		expect(rangeEvidence).not.toHaveBeenCalled();
	});

	it("refuses with nothing configured", async () => {
		delete process.env.SHIELD360_ATTACK_RANGE_ENVIRONMENTS;
		expect((await calls.layers()).status).toBe(403);
	});
});

describe("permissions", () => {
	it.each([
		["layers", "red_team.run"],
		["layers", "policies.manage"],
		["layers", "collector.manage"],
		["runs", "red_team.run"],
		["evidence", "red_team.read"],
		["hosts", "collector.read"],
		["defend", "collector.read"],
		["defend", "red_team.read"],
	] as const)("%s refuses without %s", async (name, missing) => {
		as(ALL.filter((p) => p !== missing));
		expect((await calls[name]()).status).toBe(403);
		expect(applyRangeLayers).not.toHaveBeenCalled();
		expect(startRangeRun).not.toHaveBeenCalled();
	});

	it("turning on automatic host response needs the containment permission", async () => {
		as(ALL.filter((p) => p !== "agent_authorization.manage"));
		const res = await calls.layers();
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ code: "needs_contain" });
		as(ALL.filter((p) => p !== "agent_authorization.manage"));
		const round3 = await layersRoute.PUT(request("/api/red-team/range/layers", { method: "PUT", body: { round: 3 } }));
		expect(round3.status).toBe(200);
	});
});

describe("input", () => {
	it.each([
		["layers malformed", () => layersRoute.PUT(request("/api/red-team/range/layers", { method: "PUT", raw: "{" }))],
		["layers round", () => layersRoute.PUT(request("/api/red-team/range/layers", { method: "PUT", body: { round: 9 } }))],
		["runs kind", () => runsRoute.POST(request("/api/red-team/range/runs", { method: "POST", body: { kind: "x", host: "a.example" } }))],
		["evidence ids", () => evidenceRoute.POST(request("/api/red-team/range/evidence", { method: "POST", body: { ...window, traceIds: ["nope"] } }))],
		["hosts window", () => hostRoute.POST(request("/api/red-team/range/host-issues", { method: "POST", body: { start: "x", end: "y" } }))],
	])("answers 400 (%s)", async (_n, call) => {
		expect((await call()).status).toBe(400);
	});

	it("answers 404 for an id that is not one", async () => {
		expect((await runRoute.GET(request("/api/red-team/range/runs/x"), params("../x"))).status).toBe(404);
		expect((await stopRoute.POST(request("/api/red-team/range/runs/x/stop", { method: "POST" }), params("BAD ID"))).status).toBe(404);
	});
});

describe("flow", () => {
	it("sets a round and audits it without secrets", async () => {
		const res = await calls.layers();
		expect(res.status).toBe(200);
		expect(applyRangeLayers).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "cfg_range" }), { edge: "block", app: "block", host: "auto" });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "red_team.range.layers", metadata: expect.objectContaining({ containment: "auto", traps: "block" }) }));
	});

	it("starts a black-box run; the key is in the answer and never in the audit record", async () => {
		const res = await calls.runs();
		expect(res.status).toBe(201);
		expect((await res.json()).run).toMatchObject({ runId: "cabcdefgh12", key: expect.any(String) });
		const audited = JSON.stringify((recordAuditEvent as jest.Mock).mock.calls);
		expect(audited).not.toContain("k".repeat(64));
	});

	it("reads evidence for the trace ids given", async () => {
		const res = await calls.evidence();
		expect(res.status).toBe(200);
		expect(rangeEvidence).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "cfg_range" }), [TRACE], expect.any(Object), expect.any(Function));
	});
});

describe("API keys", () => {
	it("reach the runner's and the range's routes, never the console's", () => {
		const reachable = (path: string) => ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((p) => path.startsWith(p));
		expect(reachable("/api/red-team/range/layers")).toBe(true);
		expect(reachable("/api/red-team/runner/c1/claim")).toBe(true);
		for (const path of ["/api/red-team", "/api/red-team/settings", "/api/red-team/runs", "/api/red-team/rangex"]) expect(reachable(path)).toBe(false);
	});
});
