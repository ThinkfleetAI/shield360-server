/**
 * @jest-environment node
 *
 * SHIELD: security overview charts route (app/api/security/overview).
 * Gated on the runtime-protection view permission with nothing read when
 * refused; the environment is the session's (another organization's is
 * refused); agent activity and response-record charts follow their own
 * permissions; opening is recorded as data access, polls are not. Mocked data.
 */

const mockCollector = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockTraces = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockPrisma = {
	gatewayAction: { findMany: jest.fn(async (..._a: unknown[]) => [] as unknown[]) },
	responseAction: { findMany: jest.fn(async (..._a: unknown[]) => [] as unknown[]) },
	agentIdentity: { count: jest.fn(async () => 1) },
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
	withRouteAccess: (access: string, handler: (r: Request, c: unknown) => Promise<Response>, options?: unknown) => async (r: Request, c: unknown) => (await requireRouteAccess(access, r, options)) ?? handler(r, c),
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

import * as Route from "@/app/api/security/overview/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";
import { sccCache } from "@/lib/platform/security-command/cache";
import type { SovSnapshot } from "@/lib/security/overview/shared";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const get = (path = "") => (Route.GET as (r: Request, c?: unknown) => Promise<Response>)(new Request(`https://app.shield360.ai/api/security/overview${path}`), { params: {} });
const holds = (keys: string[]) => mockPermissions.allows.mockImplementation((_g: unknown, key: string) => keys.includes(key));

beforeEach(() => {
	clearCommandCenterCache();
	sccCache.clear();
	jest.clearAllMocks();
	requireRouteAccess.mockResolvedValue(null);
	mockPermissions.allows.mockImplementation(() => true);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "db_a" }]);
});

describe("GET /api/security/overview", () => {
	it("is gated on the runtime-protection view permission and reads nothing when refused", async () => {
		requireRouteAccess.mockResolvedValueOnce(Response.json({ err: "no" }, { status: 403 }));
		expect((await get()).status).toBe(403);
		expect(requireRouteAccess.mock.calls[0][0]).toBe("compliance.dataprotection.view");
		expect(mockTraces).not.toHaveBeenCalled();
		expect(mockCollector).not.toHaveBeenCalled();
		expect(mockPrisma.responseAction.findMany).not.toHaveBeenCalled();
	});

	it("refuses an environment of another organization before reading", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "db_b" }]);
		expect((await get()).status).toBe(403);
		expect(mockTraces).not.toHaveBeenCalled();
	});

	it("hides agent activity and response-record charts from roles that may not see them", async () => {
		mockPrisma.gatewayAction.findMany.mockResolvedValue([{ createdAt: new Date(), status: "denied", agentId: "ag_1", agentName: "billing-bot" }]);
		holds(["compliance.dataprotection.view"]);
		const body = (await (await get()).json()) as { data: SovSnapshot };
		expect(body.data.agents).toEqual({ state: "denied" });
		expect(body.data.timeToBlock).toEqual({ state: "denied" });
		expect(body.data.attackers).toEqual({ state: "denied" });
		expect(JSON.stringify(body.data)).not.toContain("billing-bot");
	});

	it("scopes every database read to the caller's environment", async () => {
		await get();
		for (const call of mockPrisma.responseAction.findMany.mock.calls) expect((call[0] as { where: { databaseConfigId: string } }).where.databaseConfigId).toBe("db_a");
		for (const call of mockPrisma.gatewayAction.findMany.mock.calls) expect((call[0] as { where: { databaseConfigId: string } }).where.databaseConfigId).toBe("db_a");
	});

	it("records opening the page as data access, and not its polls", async () => {
		await get();
		await get("?poll=1");
		expect(mockAccessLog.mock.calls).toEqual([["security.overview.read"]]);
	});
});
