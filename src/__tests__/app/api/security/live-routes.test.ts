/**
 * @jest-environment node
 *
 * SHIELD: live security views routes (app/api/security/live/*).
 *
 *   - Every route needs the runtime-protection view permission; a refusal
 *     stops the request before anything is read.
 *   - The environment is the session's; one from another organization is
 *     refused. Nothing in a request names an environment.
 *   - Malformed input is 400 before any read.
 *   - Agents need the agent read permission; a full client address may be
 *     looked up only by someone who may see (and block) full addresses.
 *   - An agent of another environment is never found.
 *   - Many viewers of one environment share one set of reads.
 *   - The data is mocked: there is no live database here.
 */

const mockCollector = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockTraces = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockPrisma = {
	gatewayAction: { groupBy: jest.fn(async (..._a: unknown[]) => [] as unknown[]), findMany: jest.fn(async (..._a: unknown[]) => [] as unknown[]) },
	responseAction: { findMany: jest.fn(async (..._a: unknown[]) => [] as unknown[]) },
	agentAuthorizationProfile: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
	agentIdentity: { count: jest.fn(async () => 1), findFirst: jest.fn(async (..._a: unknown[]) => null as unknown) },
	edgeInstance: { count: jest.fn(async () => 1) },
	raspSetting: { count: jest.fn(async () => 1) },
	databaseConfig: {
		findUnique: async ({ where }: { where: { id: string } }) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id] ?? null,
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({
	requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a),
	withRouteAccess: (access: string, handler: (r: Request, c: unknown) => Promise<Response>, options?: unknown) => async (r: Request, c: unknown) => {
		const denied = await requireRouteAccess(access, r, options);
		return denied ?? handler(r, c);
	},
}));
const mockAccessLog = jest.fn();
jest.mock("@/lib/audit/route", () => ({
	withAccessLog: (action: string, h: (r: Request, c: unknown) => Promise<Response>) => async (r: Request, c: unknown) => {
		mockAccessLog(action);
		return h(r, c);
	},
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
const principal = { userId: "user_a", organisationId: "org_a", permissions: ["*"] };
const mockPermissions = { currentPrincipal: jest.fn(async () => principal), allows: jest.fn((_g: unknown, _key: string) => true) };
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => (mockPermissions.currentPrincipal as any)(...a),
	allows: (...a: unknown[]) => (mockPermissions.allows as any)(...a),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockCollector(...a), dataCollector: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })), queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a) }));

import * as Map from "@/app/api/security/live/map/route";
import * as Stream from "@/app/api/security/live/stream/route";
import * as Story from "@/app/api/security/live/story/route";
import * as Actor from "@/app/api/security/live/actor/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";
import type { LiveMapView, StreamView } from "@/lib/security/live/shared";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/security/live";
type Handler = (r: Request, c?: unknown) => Promise<Response>;
const get = (h: unknown, path: string) => (h as Handler)(new Request(`${BASE}${path}`), { params: {} });
const holds = (keys: string[]) => mockPermissions.allows.mockImplementation((_g: unknown, key: string) => keys.includes(key));
const anyRead = () => mockTraces.mock.calls.length + mockCollector.mock.calls.length + mockPrisma.gatewayAction.groupBy.mock.calls.length + mockPrisma.responseAction.findMany.mock.calls.length;

beforeEach(() => {
	clearCommandCenterCache();
	jest.clearAllMocks();
	requireRouteAccess.mockResolvedValue(null);
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mockPermissions.allows.mockImplementation(() => true);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "db_a" }]);
	mockPrisma.agentIdentity.findFirst.mockResolvedValue(null);
});

const ROUTES: [string, unknown, string][] = [
	["map", Map.GET, "/map"],
	["stream", Stream.GET, "/stream"],
	["story", Story.GET, "/story?node=app:shop"],
	["actor", Actor.GET, "/actor?kind=network&value=203.0.113.0/24"],
];

describe.each(ROUTES)("GET /api/security/live/%s", (_name, handler, path) => {
	it("is gated on the runtime-protection view permission and reads nothing when refused", async () => {
		requireRouteAccess.mockResolvedValueOnce(Response.json({ err: "no" }, { status: 403 }));
		const res = await get(handler, path);
		expect(res.status).toBe(403);
		expect(requireRouteAccess.mock.calls[0][0]).toBe("compliance.dataprotection.view");
		expect(anyRead()).toBe(0);
	});

	it("refuses an environment of another organization before reading", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "db_b" }]);
		const res = await get(handler, path);
		expect(res.status).toBe(403);
		expect(anyRead()).toBe(0);
	});

	it("answers for the caller's own environment", async () => {
		const res = await get(handler, path);
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toContain("no-store");
	});
});

describe("input", () => {
	it.each([
		[Map.GET, "/map?group=asn"],
		[Map.GET, "/map?threats=maybe"],
		[Stream.GET, "/stream?since=yesterday"],
		[Story.GET, "/story"],
		[Story.GET, "/story?node=client:__other__"],
		[Story.GET, "/story?node=app:a%27b"],
		[Actor.GET, "/actor?kind=host&value=x"],
		[Actor.GET, "/actor?kind=network&value=not-a-network"],
	])("rejects malformed input with 400 before any read (%#)", async (handler, path) => {
		const res = await get(handler, path);
		expect(res.status).toBe(400);
		expect(anyRead()).toBe(0);
	});
});

describe("what each role may see", () => {
	it("hides agents from the map for a role that may not read them", async () => {
		mockPrisma.gatewayAction.groupBy.mockResolvedValue([{ agentId: "ag_1", agentName: "billing-bot", tool: "crm.delete", status: "denied", _count: { _all: 3 } }]);
		holds(["compliance.dataprotection.view"]);
		const body = (await (await get(Map.GET, "/map")).json()) as { data: LiveMapView };
		expect(JSON.stringify(body.data)).not.toContain("billing-bot");
		expect(body.data.parts.agents).toBe("denied");
		expect(body.data.can).toEqual({ act: false, cases: false, contain: false });
		clearCommandCenterCache();
		holds(["compliance.dataprotection.view", "agent_authorization.read"]);
		const allowed = (await (await get(Map.GET, "/map")).json()) as { data: LiveMapView };
		expect(allowed.data.nodes.some((n) => n.id === "agent:ag_1")).toBe(true);
	});

	it("masks client addresses in the stream unless the caller may block them", async () => {
		mockTraces.mockResolvedValue({ data: [{ time: "2026-11-19 11:59:00.000", trace_id: "t1", network: "203.0.113.0/24", ip: "203.0.113.7", kind: "browser", app: "a", route: "/", answered: "true", findings: ["waf.blocked"] }] });
		holds(["compliance.dataprotection.view"]);
		const masked = (await (await get(Stream.GET, "/stream")).json()) as { data: StreamView };
		expect(JSON.stringify(masked.data)).not.toContain("203.0.113.7");
		expect(masked.data.events[0].actor).toBe("203.0.113.0/24");
		holds(["compliance.dataprotection.view", "collector.enroll", "collector.policy"]);
		const full = (await (await get(Stream.GET, "/stream")).json()) as { data: StreamView };
		expect(full.data.events[0].actor).toBe("203.0.113.7");
	});

	it("records opening the stream as data access, and not its polls", async () => {
		await get(Stream.GET, "/stream");
		await get(Stream.GET, `/stream?since=${encodeURIComponent(new Date().toISOString())}`);
		expect(mockAccessLog.mock.calls).toEqual([["security.live_stream.read"]]);
	});

	it("lets only those who may see full addresses look one up", async () => {
		holds(["compliance.dataprotection.view"]);
		const res = await get(Actor.GET, "/actor?kind=ip&value=203.0.113.7");
		expect(res.status).toBe(403);
		expect(mockTraces).not.toHaveBeenCalled();
		holds(["compliance.dataprotection.view", "collector.enroll", "collector.policy"]);
		expect((await get(Actor.GET, "/actor?kind=ip&value=203.0.113.7")).status).toBe(200);
	});

	it("needs the agent read permission for an agent, and never finds one of another environment", async () => {
		holds(["compliance.dataprotection.view"]);
		expect((await get(Actor.GET, "/actor?kind=agent&value=ag_1")).status).toBe(403);
		expect((await get(Story.GET, "/story?node=agent:ag_1")).status).toBe(403);
		holds(["compliance.dataprotection.view", "agent_authorization.read"]);
		const res = await get(Actor.GET, "/actor?kind=agent&value=ag_other");
		expect(res.status).toBe(200);
		expect(mockPrisma.agentIdentity.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "ag_other", databaseConfigId: "db_a" } }));
		const body = (await res.json()) as { data: { found: boolean; act: { agentId: string | null } } };
		expect(body.data.found).toBe(false);
		expect(body.data.act.agentId).toBeNull();
	});

	it("scopes every Postgres read to the caller's environment", async () => {
		await get(Map.GET, "/map");
		for (const call of mockPrisma.gatewayAction.groupBy.mock.calls) expect((call[0] as { where: { databaseConfigId: string } }).where.databaseConfigId).toBe("db_a");
		for (const call of mockPrisma.responseAction.findMany.mock.calls) expect((call[0] as { where: { databaseConfigId: string } }).where.databaseConfigId).toBe("db_a");
	});
});

describe("shared reads", () => {
	it("answers many viewers of the map, with different filters, from one set of reads", async () => {
		await get(Map.GET, "/map");
		const traces = mockTraces.mock.calls.length;
		const collector = mockCollector.mock.calls.length;
		for (const path of ["/map?group=country", "/map?threats=1", "/map?app=shop", "/map"]) expect((await get(Map.GET, path)).status).toBe(200);
		expect(mockTraces.mock.calls.length).toBe(traces);
		expect(mockCollector.mock.calls.length).toBe(collector);
		expect(traces).toBe(1);
	});
});
