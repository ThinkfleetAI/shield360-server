/**
 * @jest-environment node
 *
 * SHIELD: investigation route (app/api/security/investigation).
 *
 *   - It needs the runtime-protection view permission; a refusal stops the
 *     request before anything is read. Without a session nothing is read.
 *   - The environment is the session's; one of another organization is
 *     refused. Nothing in the request names an environment: the reads get
 *     the session's.
 *   - Malformed input is 400 before any read.
 *   - A full address or a user needs the permission to see full addresses,
 *     an agent the agent read permission, a host the host agent's.
 *   - A subject the environment does not have is 404.
 *   - Every look is recorded as data access.
 */

const mockRead = jest.fn();
jest.mock("@/lib/security/investigation/read", () => ({ readInvestigation: (...a: unknown[]) => mockRead(...a) }));
const mockPrisma = {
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
const mockCanSeeIps = jest.fn(async () => true);
jest.mock("@/lib/platform/edge/block-address", () => ({ canSeeClientIps: () => mockCanSeeIps() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET } from "@/app/api/security/investigation/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import type { InvestigationRaw } from "@/lib/security/investigation/timeline";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/security/investigation";
const get = (q: string) => (GET as (r: Request, c?: unknown) => Promise<Response>)(new Request(`${BASE}?${q}`), { params: {} });
const holds = (keys: string[]) => mockPermissions.allows.mockImplementation((_g: unknown, key: string) => keys.includes(key));

const raw = (subject: InvestigationRaw["subject"]): InvestigationRaw => ({
	subject,
	label: "",
	window: { start: new Date(Date.now() - 3_600_000), end: new Date() },
	client: null,
	isSubject: false,
	records: [],
	systemLogs: [],
	appLogs: [],
	gateway: [],
	reads: {},
	truncated: false,
	case: null,
	aiFinding: null,
	storedStory: null,
	blockTarget: null,
	agentName: null,
	now: new Date(),
});

beforeEach(() => {
	jest.clearAllMocks();
	requireRouteAccess.mockResolvedValue(null);
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mockPermissions.allows.mockImplementation(() => true);
	mockCanSeeIps.mockResolvedValue(true);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "db_a" }]);
	mockRead.mockImplementation(async (_env: string, subject: InvestigationRaw["subject"]) => ({ ok: true, raw: raw(subject) }));
});

describe("GET /api/security/investigation", () => {
	it("is gated on the runtime-protection view permission and reads nothing when refused", async () => {
		requireRouteAccess.mockResolvedValueOnce(Response.json({ err: "no" }, { status: 403 }));
		const res = await get("network=203.0.113.0/24");
		expect(res.status).toBe(403);
		expect(requireRouteAccess.mock.calls[0][0]).toBe("compliance.dataprotection.view");
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("reads nothing without a session", async () => {
		mocked(requireCollectorSession).mockResolvedValue([Response.json({ err: "Unauthorized" }, { status: 401 }), null]);
		const res = await get("network=203.0.113.0/24");
		expect(res.status).toBe(401);
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("refuses an environment of another organization before reading", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "db_b" }]);
		const res = await get("network=203.0.113.0/24");
		expect(res.status).toBe(403);
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("reads the session's environment, whatever the request says, and records the look", async () => {
		const res = await get("network=203.0.113.0/24&databaseConfigId=db_b");
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toContain("no-store");
		expect(mockRead.mock.calls[0][0]).toBe("db_a");
		expect(mockAccessLog).toHaveBeenCalledWith("security.investigation.read");
		const body = await res.json();
		expect(body.data.subject).toEqual({ kind: "network", value: "203.0.113.0/24" });
		expect(Object.keys(body.data.layers)).toEqual(["edge", "app", "os", "identity", "agents"]);
	});

	it.each([["", "subject"], ["ip=nope", "ip"], ["host=';DROP", "host"], ["network=203.0.113.0/24&from=x", "from"], ["network=203.0.113.0/24&from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z", "window"]])("refuses %s with 400 before reading", async (q, field) => {
		const res = await get(q);
		expect(res.status).toBe(400);
		expect((await res.json()).field).toBe(field);
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("needs the full-address permission for an address or a user, the agent one for an agent, the host one for a host, the case one for a case", async () => {
		mockCanSeeIps.mockResolvedValue(false);
		expect((await get("ip=203.0.113.7")).status).toBe(403);
		expect((await get("user=alice")).status).toBe(403);
		holds(["compliance.dataprotection.view"]);
		expect((await get("agent=agt_1")).status).toBe(403);
		expect((await get("host=web-1")).status).toBe(403);
		expect((await get("case=ckabcdefghijklmnopqrst")).status).toBe(403);
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("passes what the role may see to the reads, and masks an address it may not see", async () => {
		mockCanSeeIps.mockResolvedValue(false);
		holds(["compliance.dataprotection.view"]);
		const res = await get("network=203.0.113.0/24");
		expect(res.status).toBe(200);
		expect(mockRead.mock.calls[0][3]).toEqual({ hosts: false, agents: false, clientIps: false, act: false });
		const body = await res.json();
		expect(body.data.can).toEqual({ act: false, contain: false, cases: false, hosts: false, agents: false, clientIps: false });
		expect(body.data.actions).toEqual([]);
	});

	it("is 404 for a subject the environment does not have", async () => {
		mockRead.mockResolvedValueOnce({ ok: false, reason: "not_found" });
		expect((await get("host=web-9")).status).toBe(404);
	});

	it("is 500 without detail when a read throws", async () => {
		mockRead.mockRejectedValueOnce(new Error("secret detail"));
		const res = await get("network=203.0.113.0/24");
		expect(res.status).toBe(500);
		expect(JSON.stringify(await res.json())).not.toContain("secret detail");
	});
});
