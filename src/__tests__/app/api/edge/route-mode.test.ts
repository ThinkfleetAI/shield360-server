/**
 * @jest-environment node
 *
 * SHIELD: POST /api/edge/route-mode, one route's WAF mode from a runtime event.
 *
 *   - Needs collector.manage; scoped to the session's environment.
 *   - Changes only that route's mode; undo puts back what was there and leaves
 *     no empty entry to count against the limit.
 *   - Refuses "*", malformed JSON and unknown modes. Audited with what it replaced.
 */

type Row = Record<string, any>;
const mockRows: Row[] = [];
const mockPrisma: any = {
	edgeSettings: {
		upsert: jest.fn(async ({ where, create }: any) => {
			const found = mockRows.find((r) => r.databaseConfigId === where.databaseConfigId);
			if (found) return found;
			const row: Row = { ...create, waf: null };
			mockRows.push(row);
			return row;
		}),
		findUnique: jest.fn(async ({ where }: any) => mockRows.find((r) => r.databaseConfigId === where.databaseConfigId) ?? null),
		update: jest.fn(async ({ where, data }: any) => Object.assign(mockRows.find((r) => r.databaseConfigId === where.databaseConfigId)!, data)),
	},
	$queryRaw: jest.fn(async () => []),
};
mockPrisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(mockPrisma));

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async () => "org_a"),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as RouteMode from "@/app/api/edge/route-mode/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { emptyEdgeWaf, emptyRouteSettings, MAX_EDGE_WAF_ROUTES } from "@/lib/platform/edge/waf-settings";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const post = (body: unknown) =>
	(RouteMode.POST as unknown as (r: Request, c: unknown) => Promise<Response>)(
		new Request("https://app.shield360.ai/api/edge/route-mode", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }),
		{}
	);
const routes = (db = "db_current") => mockRows.find((r) => r.databaseConfigId === db)?.waf?.routes;

beforeEach(() => {
	jest.clearAllMocks();
	mockRows.length = 0;
	requireRouteAccess.mockResolvedValue(null);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_current" }]);
});

it("needs collector.manage", async () => {
	requireRouteAccess.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
	expect((await post({ route: "base316-app", mode: "block" })).status).toBe(403);
	expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
	expect(mockRows).toEqual([]);
});

it("sets one route, keeps the rest of its settings, says what it replaced and audits it", async () => {
	const waf = emptyEdgeWaf();
	waf.routes["base316-app"] = { ...emptyRouteSettings(), mode: "monitor", paranoiaLevel: 2 };
	waf.routes.other = { ...emptyRouteSettings(), mode: "monitor" };
	mockRows.push({ databaseConfigId: "db_current", waf }, { databaseConfigId: "db_other", waf: emptyEdgeWaf() });

	const res = await post({ route: "base316-app", mode: "block" });
	expect(await res.json()).toEqual({ data: { route: "base316-app", mode: "block", before: "monitor", changed: true } });
	expect(routes()["base316-app"]).toMatchObject({ mode: "block", paranoiaLevel: 2 });
	expect(routes().other.mode).toBe("monitor");
	expect(routes("db_other")).toEqual({});
	const audited = mocked(writeAuditEvent).mock.calls.map((c) => c[0]).find((e: Row) => e.action === "edge.route.mode");
	expect(audited).toMatchObject({ targetId: "base316-app", metadata: { mode: "block", before: "monitor", changed: true } });
});

it("undo removes an entry the block created, and a repeat changes nothing", async () => {
	const first = await (await post({ route: "demo-api", mode: "block" })).json();
	expect(first.data.before).toBeNull();
	expect((await (await post({ route: "demo-api", mode: "block" })).json()).data.changed).toBe(false);
	await post({ route: "demo-api", mode: first.data.before });
	expect(routes()).toEqual({});
});

it("refuses a new route past the limit", async () => {
	const waf = emptyEdgeWaf();
	for (let i = 0; i < MAX_EDGE_WAF_ROUTES; i++) waf.routes[`r${i}`] = { ...emptyRouteSettings(), mode: "block" };
	mockRows.push({ databaseConfigId: "db_current", waf });
	const res = await post({ route: "one-more", mode: "block" });
	expect(res.status).toBe(409);
	expect((await res.json()).reason).toBe("full");
});

it.each([["{not json"], [{}], [{ route: "*", mode: "block" }], [{ route: "Bad Route", mode: "block" }], [{ route: "ok", mode: "off" }], [{ route: "ok" }]])("refuses %j", async (body) => {
	expect((await post(body)).status).toBe(400);
	expect(mockRows).toEqual([]);
});
