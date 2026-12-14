/**
 * @jest-environment node
 *
 * SHIELD: crawler handling routes — GET/PUT /api/edge/crawlers (collector.read
 * to read, collector.manage to save, audited, strict body, 400 for malformed
 * input, scoped to the session's environment) and the "Who's crawling you"
 * reads (collector.read, strict parameters).
 */

const mockSettings: Record<string, any>[] = [];
const mockPrisma: any = {
	edgeCrawlerSettings: {
		findUnique: jest.fn(async ({ where }: any) => mockSettings.find((r) => r.databaseConfigId === where.databaseConfigId) ?? null),
		upsert: jest.fn(async ({ where, create, update }: any) => {
			const row = mockSettings.find((r) => r.databaseConfigId === where.databaseConfigId);
			if (row) Object.assign(row, update);
			else mockSettings.push({ ...create });
			return row ?? create;
		}),
	},
	crawlerRangeSet: { findMany: jest.fn(async () => [{ set: "anthropic", prefixes: ["216.73.216.0/22"], fetchedAt: new Date("2026-11-21T00:00:00Z"), lastTriedAt: new Date(), lastError: null }]) },
	securityRuleSetVersion: { findFirst: jest.fn(async () => null) },
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockPrisma; } }));
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/lifecycle", () => ({ isDatabaseConfigReadOnly: jest.fn(async () => false) }));
const mockAudit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async (id: string) => `org_of_${id}`),
	writeAuditEvent: (...a: unknown[]) => mockAudit(...a),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/edge/crawler-ranges", () => ({
	...jest.requireActual("@/lib/platform/edge/crawler-ranges"),
	refreshCrawlerRangesSoon: jest.fn(),
}));
const mockQuery = jest.fn(async (..._a: unknown[]) => ({ data: [{ name: "googlebot", result: "verified", kind: "crawler", category: "search_crawler", requests: 3, bytes: 10, blocked: 0, paths: ["/"], networks: 1 }] as unknown[], err: null as unknown }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "otel_traces" })),
	queryScopedTracesSql: (...a: unknown[]) => mockQuery(...a),
}));

import * as Crawlers from "@/app/api/edge/crawlers/route";
import * as Traffic from "@/app/api/edge/crawlers/traffic/route";
import * as Requests from "@/app/api/edge/crawlers/requests/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { edgeCrawlersFor } from "@/lib/platform/edge/crawlers-store";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai";
const call = (handler: unknown, request: Request) => (handler as (r: Request, c: unknown) => Promise<Response>)(request, {});
const put = (body: unknown) => new Request(`${BASE}/api/edge/crawlers`, { method: "PUT", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });

beforeEach(() => {
	jest.clearAllMocks();
	mockSettings.length = 0;
	requireRouteAccess.mockResolvedValue(null);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_current" }]);
});

describe("GET/PUT /api/edge/crawlers", () => {
	it("needs collector.read to read and collector.manage to save", async () => {
		const res = await call(Crawlers.GET, new Request(`${BASE}/api/edge/crawlers`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		expect(((await res.json()) as { saved: boolean; settings: { enabled: boolean } }).settings.enabled).toBe(true);
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		expect((await call(Crawlers.PUT, put({ enabled: false }))).status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(mockSettings).toHaveLength(0);
	});

	it("saves in the session's environment, is audited, and Edge's section follows", async () => {
		const res = await call(Crawlers.PUT, put({ enabled: true, categories: { ai_training_crawler: { public: "block" } }, routes: { web: "app" } }));
		expect(res.status).toBe(200);
		expect(mockSettings).toHaveLength(1);
		expect(mockSettings[0].databaseConfigId).toBe("db_current");
		expect(mockAudit).toHaveBeenCalled();
		const section = (await edgeCrawlersFor("db_current")) as any;
		expect(section).toMatchObject({ schema: 1, categories: { ai_training_crawler: { public: "block" } }, routes: { web: "app" }, ranges: [{ set: "anthropic" }] });
		const other = (await edgeCrawlersFor("db_other")) as any;
		expect(other.categories.ai_training_crawler.public).toBe("allow"); // another environment keeps the defaults
	});

	it("returns 400 for malformed or invalid input and saves nothing", async () => {
		for (const body of ["{nope", [], { enabled: "yes" }, { enabled: true, categories: { fake_crawler: { public: "allow" } } }, { enabled: true, surprise: 1 }]) {
			const res = await call(Crawlers.PUT, put(body));
			expect([body, res.status]).toEqual([body, 400]);
		}
		expect(mockSettings).toHaveLength(0);
	});
});

describe("Who's crawling you routes", () => {
	it("read with collector.read and refuse unfit parameters", async () => {
		const res = await call(Traffic.GET, new Request(`${BASE}/api/edge/crawlers/traffic?window=24h`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		expect(((await res.json()) as { rows: { state: string }[] }).rows[0].state).toBe("verified");
		expect((await call(Traffic.GET, new Request(`${BASE}/api/edge/crawlers/traffic?window=1y`))).status).toBe(400);
		expect((await call(Requests.GET, new Request(`${BASE}/api/edge/crawlers/requests?name=x'--`))).status).toBe(400);
		const ok = await call(Requests.GET, new Request(`${BASE}/api/edge/crawlers/requests?name=googlebot&state=spoofed`));
		expect(ok.status).toBe(200);
		expect((mockQuery.mock.calls.at(-1)?.[0] as string) ?? "").toContain("{name:String}");
		mockQuery.mockResolvedValueOnce({ data: [], err: new Error("down") });
		expect((await call(Traffic.GET, new Request(`${BASE}/api/edge/crawlers/traffic`))).status).toBe(502);
	});
});
