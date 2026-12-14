/**
 * @jest-environment node
 *
 * SHIELD: Shield360 Edge instances and live requests — GET /api/app-security/edge-instances and edge-live,
 * with the same access and scoping as runtime events. (Setup shared with runtime-events-route.test.ts.)
 * Reading
 * needs Data protection, checked on the server. The environment is the
 * caller's current one and must belong to their organization; nothing in the
 * request names a database. A bad source or window is 400 before anything
 * is read. WAF events come from the config's own otel_traces, Tetragon
 * events from its otel_logs; filter values are bound parameters.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_LOGS_TABLE_NAME: "otel_logs" }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
const mockRecorded: string[] = [];
jest.mock("@/lib/audit/route", () => ({
	withAccessLog: (action: string, handler: (r: Request) => Promise<Response>) => async (r: Request) => {
		mockRecorded.push(action);
		return handler(r);
	},
}));
jest.mock("@/lib/platform/edge/store", () => ({ listEdgeInstances: jest.fn(async () => []) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: jest.fn() } } }));
const mockTraces = jest.fn();
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async (id: string) => ({ table: `db_${id}.otel_traces`, where: "1 = 1" })),
	queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a),
}));

import { GET as INSTANCES } from "@/app/api/app-security/edge-instances/route";
import { GET as LIVE } from "@/app/api/app-security/edge-live/route";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";

const READ = ["compliance.dataprotection.view"];
const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);

beforeEach(() => {
	jest.clearAllMocks();
	mockRecorded.length = 0;
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: "proj_a", project: { organisationId: "org_a" } });
	mockTraces.mockResolvedValue({ data: [{ name: "edge-prod", requests: 3, routes: ["shop"], span_id: "s1", time: "2026-11-04 18:00:00" }], err: null });
});

describe("Edge instances and live routes", () => {
	it("reads the caller's own config and needs Data protection", async () => {
		as(READ);
		const res = await INSTANCES(new Request("http://localhost/api/app-security/edge-instances"));
		expect(res.status).toBe(200);
		expect((await res.json()).data[0]).toMatchObject({ name: "edge-prod", requests: 3 });
		expect(mockTraces.mock.calls[0][0]).toContain("FROM db_cfg_a.otel_traces");
		as([]);
		expect((await LIVE(new Request("http://localhost/api/app-security/edge-live"))).status).toBe(403);
	});

	it("records the live view when it opens, not on every poll", async () => {
		as(READ);
		await LIVE(new Request("http://localhost/api/app-security/edge-live?instance=edge-prod"));
		await LIVE(new Request("http://localhost/api/app-security/edge-live?instance=edge-prod&since=2026-11-04T18:00:00.000Z"));
		await LIVE(new Request("http://localhost/api/app-security/edge-live?instance=edge-prod&since=2026-11-04T18:00:05.000Z"));
		expect(mockRecorded).toEqual(["security.edge_live.read"]);
		expect(mockTraces).toHaveBeenCalledTimes(3);
	});
});
