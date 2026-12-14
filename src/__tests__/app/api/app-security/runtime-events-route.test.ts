/**
 * @jest-environment node
 *
 * SHIELD: runtime events — GET /api/app-security/runtime-events. Reading
 * needs Data protection, checked on the server. The environment is the
 * caller's current one and must belong to their organization; nothing in the
 * request names a database. A bad source or window is 400 before anything
 * is read. WAF events come from the config's own otel_traces, Tetragon
 * events from its otel_logs; filter values are bound parameters.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_LOGS_TABLE_NAME: "otel_logs" }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
const mockNarrowed = { value: null as string | null };
jest.mock("@/lib/modules/enforcement", () => ({
	refuseMissingModule: jest.fn(async () => null),
	// SHIELD: free app protection — the narrower view keeps Tetragon's events Security's.
	narrowedModuleFor: jest.fn(async () => mockNarrowed.value),
	moduleRequiredResponse: (module: string) => Response.json({ code: "module_required", module }, { status: 402 }),
}));
jest.mock("@/lib/audit/route", () => ({ withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: jest.fn() } } }));
const mockTraces = jest.fn();
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async (id: string) => ({ table: `db_${id}.otel_traces`, where: "1 = 1" })),
	queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a),
}));

// SHIELD: security drill-down — ?srule= reads the environment's stored rule set.
const mockRuleSet = jest.fn();
jest.mock("@/lib/security/rules/store", () => ({ getRuleSet: (...a: unknown[]) => mockRuleSet(...a) }));

// SHIELD: app identity — the names and Edge routes an app goes by, from the caller's own environment.
const mockAliases = jest.fn();
jest.mock("@/lib/security/app-aliases-read", () => ({ resolveAppAliases: (...a: unknown[]) => mockAliases(...a) }));

import { GET } from "@/app/api/app-security/runtime-events/route";
import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";

const READ = ["compliance.dataprotection.view"];
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
const logs = dataCollector as jest.Mock;
const get = (qs: string) => GET(new Request(`http://localhost/api/app-security/runtime-events${qs}`));

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	mockTraces.mockImplementation(async (sql: string) => {
		if (sql.includes("toStartOfInterval")) return { data: [{ at: "2026-11-03 11:30:00", key: "blocked", count: 2 }], err: null };
		if (sql.includes("AS value")) return { data: [{ value: "sqli", count: 2 }], err: null };
		if (sql.includes("GROUP BY key")) return { data: [{ key: "blocked", count: 2 }], err: null };
		return { data: [{ time: "2026-11-03 11:58:01.1", trace_id: "t1", span_id: "s1", decision: "blocked", route: "checkout", rules: "942100", attacks: "sqli" }], err: null };
	});
	logs.mockResolvedValue({ data: [], err: null });
});

describe("GET /api/app-security/runtime-events", () => {
	it("narrows WAF events to an app under every name and Edge route it goes by (SHIELD: app identity)", async () => {
		as(READ);
		mockAliases.mockResolvedValue({ app: "base316-saas", names: ["base316-saas"], routes: ["base316-app"], sharedNames: ["base316"], sharedRoutes: [] });
		const res = await get("?source=waf&parts=list&app=base316-saas");
		expect(res.status).toBe(200);
		expect(mockAliases).toHaveBeenCalledWith("cfg_a", "base316-saas");
		const [sql, scope, configId, options] = mockTraces.mock.calls[0];
		expect(configId).toBe("cfg_a");
		expect(scope.table).toBe("db_cfg_a.otel_traces");
		expect(sql).toContain("has({appNames:Array(String)}, ev_attrs['shield360.rasp.app']) OR has({appRoutes:Array(String)}, ev_attrs['shield360.edge.route'])");
		// Bound, never written into the query; a shared Edge name is not a WAF match (the route decides).
		expect(sql).not.toContain("base316");
		expect(options.query_params).toMatchObject({ appNames: ["base316-saas"], appRoutes: ["base316-app"] });
		expect(options.query_params).not.toHaveProperty("app");
	});

	it("keeps the exact app filter where the app's aliases cannot be resolved", async () => {
		as(READ);
		mockAliases.mockResolvedValue(null);
		await get("?source=waf&parts=list&app=shop");
		expect(mockTraces.mock.calls[0][0]).toContain("ev_attrs['shield360.rasp.app'] = {app:String}");
		expect(mockTraces.mock.calls[0][3].query_params).toMatchObject({ app: "shop" });
	});

	it("reads WAF events from the caller's own config, with series and summary", async () => {
		as(READ);
		const res = await get("?source=waf&decision=blocked&route=checkout&insights=1");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.source).toBe("waf");
		expect(data.rows[0]).toMatchObject({ decision: "blocked", ruleIds: ["942100"], attacks: ["sqli"] });
		expect(data.summary).toMatchObject({ total: 2, top: [{ value: "sqli", count: 2 }] });
		expect(data.series).toEqual([{ at: "2026-11-03 11:30:00", key: "blocked", count: 2 }]);
		// The list, series, summary and top, then the Edge report's eight reads.
		expect(mockTraces).toHaveBeenCalledTimes(12);
		for (const [sql, , config, options] of mockTraces.mock.calls) {
			expect(sql).toContain("FROM db_cfg_a.otel_traces");
			expect(config).toBe("cfg_a");
			expect(options.query_params).toMatchObject({ decision: "blocked", route: "checkout" });
		}
		expect(logs).not.toHaveBeenCalled();
	});

	it("shows full client addresses only to people who may block them", async () => {
		mockTraces.mockImplementation(async (sql: string) => {
			if (sql.includes("toStartOfInterval") || sql.includes("AS value") || sql.includes("GROUP BY key")) return { data: [], err: null };
			return { data: [{ time: "2026-11-03 11:58:01.1", trace_id: "t1", span_id: "s1", decision: "blocked", client_ip: "203.0.113.7", client_network: "203.0.113.0/24" }], err: null };
		});
		as(READ);
		let body = await (await get("?source=waf&client=203.0.113.7")).json();
		expect(body.clientIps).toBe(false);
		expect(body.data.rows[0]).toMatchObject({ clientIp: "", clientNetwork: "203.0.113.0/24" });
		// A single-address filter would say whether that address was seen.
		for (const [, , , options] of mockTraces.mock.calls) expect(options.query_params.client).toBeUndefined();

		mockTraces.mockClear();
		await get("?source=waf&client=203.0.113.0/24");
		expect(mockTraces.mock.calls[0][3].query_params.client).toBe("203.0.113.0/24");

		as([...READ, "collector.enroll", "collector.policy"]);
		mockTraces.mockClear();
		body = await (await get("?source=waf&client=203.0.113.7")).json();
		expect(body.clientIps).toBe(true);
		expect(body.data.rows[0]).toMatchObject({ clientIp: "203.0.113.7", clientNetwork: "203.0.113.0/24" });
		expect(mockTraces.mock.calls[0][3].query_params.client).toBe("203.0.113.7");
	});

	it("skips the Edge report where it is not shown (All detections)", async () => {
		as(READ);
		const res = await get("?source=waf");
		expect(res.status).toBe(200);
		expect((await res.json()).data.insights).toBeUndefined();
		expect(mockTraces).toHaveBeenCalledTimes(4);
	});

	it("reads Tetragon policy matches from the config's own logs", async () => {
		as(READ);
		const res = await get("?source=tetragon&namespace=shop");
		expect(res.status).toBe(200);
		expect(logs).toHaveBeenCalledTimes(4);
		for (const [params, kind, config] of logs.mock.calls) {
			expect(params.query).toContain("FROM otel_logs");
			expect(params.query_params).toMatchObject({ namespace: "shop" });
			expect(kind).toBe("query");
			expect(config).toBe("cfg_a");
		}
	});

	// SHIELD: free app protection — without Security, WAF events are open and Tetragon's are not.
	it("on the free tool's narrower view, serves WAF events and refuses Tetragon's", async () => {
		as(READ);
		mockNarrowed.value = "security";
		try {
			expect((await get("?source=waf")).status).toBe(200);
			const refused = await get("?source=tetragon");
			expect(refused.status).toBe(402);
			expect(await refused.json()).toMatchObject({ code: "module_required", module: "security" });
			expect(logs).not.toHaveBeenCalled();
		} finally {
			mockNarrowed.value = null;
		}
	});

	it("refuses a role without Data protection", async () => {
		as(["observability.read"]);
		expect((await get("?source=waf")).status).toBe(403);
		expect(mockTraces).not.toHaveBeenCalled();
	});

	it("refuses a caller without a session", async () => {
		as(null);
		expect((await get("?source=waf")).status).toBe(401);
	});

	it("refuses another organization's project", async () => {
		as(READ, "org_b");
		expect((await get("?source=waf")).status).toBe(403);
		expect(mockTraces).not.toHaveBeenCalled();
	});

	it("answers 400 to an unknown source, a window over 30 days or an unknown part", async () => {
		as(READ);
		expect((await get("?source=sql")).status).toBe(400);
		expect((await get("?source=waf&parts=summary,raw")).status).toBe(400);
		expect((await get("?source=waf&start=2026-08-01T00:00:00Z&end=2026-11-01T00:00:00Z")).status).toBe(400);
		expect(mockTraces).not.toHaveBeenCalled();
	});

	it("answers 500 without the store's error text when the read fails", async () => {
		as(READ);
		mockTraces.mockResolvedValue({ data: null, err: "Code: 60. Table db_cfg_a.otel_traces does not exist" });
		const res = await get("?source=waf");
		expect(res.status).toBe(500);
		expect(JSON.stringify(await res.json())).not.toContain("Code: 60");
	});
});

describe("one rule's events (?srule=)", () => {
	const target = { apps: ["shop"], paths: [], methods: [] };
	beforeEach(() => {
		mockRuleSet.mockResolvedValue({
			set: {
				rules: [
					{ id: "r1", name: "CRS 942100", enabled: true, threat: { kind: "managed_rule", ruleId: 942100 }, source: { kind: "any" }, target, action: "block" },
					{ id: "r2", name: "raw", enabled: true, threat: { kind: "edge_entry" }, source: { kind: "any" }, target, action: "block" },
				],
			},
		});
	});

	it("filters the events by the rule's own condition, read from this environment's rule set", async () => {
		as(READ);
		const res = await get("?source=waf&srule=r1");
		expect(res.status).toBe(200);
		expect(mockRuleSet).toHaveBeenCalledWith("cfg_a");
		for (const [sql, , , options] of mockTraces.mock.calls) {
			expect(sql).toContain("{srm:String}");
			expect(options.query_params).toMatchObject({ srm: "942100", sra: ["shop"] });
		}
	});

	it("is a 404 for a rule not in the set and a 400 for one Edge cannot say", async () => {
		as(READ);
		expect((await get("?source=waf&srule=nope")).status).toBe(404);
		expect((await get("?source=waf&srule=r2")).status).toBe(400);
		expect(mockTraces).not.toHaveBeenCalled();
	});

	it("drops a malformed rule id", async () => {
		as(READ);
		expect((await get("?source=waf&srule=a%20b")).status).toBe(200);
		expect(mockRuleSet).not.toHaveBeenCalled();
	});
});
