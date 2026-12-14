/**
 * @jest-environment node
 *
 * SHIELD: web analytics — the console's read routes: observability.read
 * required, the caller's own project and environment only, 400 for any
 * malformed parameter, full addresses only for roles that see them, Edge and
 * RASP rows only with the runtime-protection view; and the browser ingest
 * writing page views and links only for page spans.
 */

type Row = Record<string, any>;
const db = { keys: [] as Row[] };
const fakeDb = {
	browserKey: {
		count: async ({ where }: Row) => db.keys.filter((k) => k.databaseConfigId === where.databaseConfigId && !k.revokedAt).length,
	},
	databaseConfig: { findUnique: async ({ where }: Row) => ({ projectId: `project_${where.id}`, project: { organisationId: "org_a" } }) },
	user: { findUnique: async () => ({ email: "admin@example.com" }) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fakeDb;
	},
}));

const reads: { sql: string; tenantId?: string; params: Row }[] = [];
const replies: { match: RegExp; rows: Row[] }[] = [];
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "tenant_db.otel_traces", where: "1 = 1" })),
	queryScopedTracesSql: jest.fn(async (sql: string, _scope: unknown, tenantId: string, options: Row) => {
		reads.push({ sql, tenantId, params: options.query_params });
		return { data: replies.find((r) => r.match.test(sql))?.rows ?? [] };
	}),
}));
const collectorReads: { query: string; params: Row }[] = [];
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async (params: Row) => {
		collectorReads.push({ query: params.query, params: params.query_params });
		return { data: [{ at: 1, app: "shop", route: "/pay", attack: "sql_injection", rule: "r1", decision: "blocked", count: 1, traceId: "t1" }] };
	}),
}));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
const tenant = { id: "cfg_a" };
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, tenant.id]) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Overview from "@/app/api/telemetry/web-analytics/route";
import * as Pages from "@/app/api/telemetry/web-analytics/pages/route";
import * as Page from "@/app/api/telemetry/web-analytics/page/route";
import * as Acquisition from "@/app/api/telemetry/web-analytics/acquisition/route";
import * as Audience from "@/app/api/telemetry/web-analytics/audience/route";
import * as Visitors from "@/app/api/telemetry/web-analytics/visitors/route";
import * as Timeline from "@/app/api/telemetry/web-analytics/timeline/route";
import { currentPrincipal } from "@/lib/rbac/permissions";

const VISITOR = "3f2b8c1e-9d4a-4f6b-8e2a-1c3d5e7f9a0b";
const SESSION = "a".repeat(32);
const req = (path: string) => new Request(`https://app.shield360.test${path}`);
const call = async (route: { GET: unknown }, path: string) => (route.GET as (r: Request, c: unknown) => Promise<Response>)(req(path), {});
const as = (permissions: string[]) => (currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
const OBSERVER = ["observability.read"];
const SECURITY = ["observability.read", "collector.enroll", "collector.policy", "compliance.dataprotection.view"];

beforeEach(() => {
	reads.length = 0;
	collectorReads.length = 0;
	replies.length = 0;
	tenant.id = "cfg_a";
	db.keys = [{ databaseConfigId: "cfg_a", revokedAt: null }];
	as(OBSERVER);
});

describe("authorization and scoping", () => {
	it("refuses callers without observability.read", async () => {
		as([]);
		for (const [route, path] of [
			[Overview, "/api/telemetry/web-analytics"],
			[Pages, "/api/telemetry/web-analytics/pages"],
			[Page, "/api/telemetry/web-analytics/page?path=/"],
			[Acquisition, "/api/telemetry/web-analytics/acquisition"],
			[Audience, "/api/telemetry/web-analytics/audience"],
			[Visitors, "/api/telemetry/web-analytics/visitors"],
			[Timeline, `/api/telemetry/web-analytics/timeline?kind=session&value=${SESSION}`],
		] as const) {
			expect((await call(route, path)).status).toBe(403);
		}
		expect(reads).toHaveLength(0);
	});

	it("reads only the caller's environment and project, from its own tables", async () => {
		tenant.id = "cfg_z";
		for (const [route, path] of [
			[Overview, "/api/telemetry/web-analytics?range=30d"],
			[Pages, "/api/telemetry/web-analytics/pages"],
			[Page, "/api/telemetry/web-analytics/page?path=/pricing"],
			[Acquisition, "/api/telemetry/web-analytics/acquisition"],
			[Audience, "/api/telemetry/web-analytics/audience"],
			[Visitors, "/api/telemetry/web-analytics/visitors"],
		] as const) {
			expect((await call(route, path)).status).toBe(200);
		}
		expect(reads.length).toBeGreaterThan(5);
		for (const r of reads) {
			expect(r.tenantId).toBe("cfg_z");
			expect(Object.values(r.params)).toEqual(expect.arrayContaining(["cfg_z", "project_cfg_z"]));
			expect(r.sql).toMatch(/tenant_db\.shield360_web_(page_views|page_daily|identity_links)/);
			expect(r.sql).not.toContain("__PV__");
		}
	});

	it("says the environment is off when it has no live browser key", async () => {
		db.keys = [];
		const { data } = await (await call(Overview, "/api/telemetry/web-analytics")).json();
		expect(data).toMatchObject({ enabled: false, pageViews: 0, range: "7d" });
	});
});

describe("malformed input", () => {
	it.each([
		[Overview, "/api/telemetry/web-analytics?range=1y"],
		[Pages, "/api/telemetry/web-analytics/pages?range=forever"],
		[Page, "/api/telemetry/web-analytics/page"],
		[Page, "/api/telemetry/web-analytics/page?path=nope"],
		[Page, `/api/telemetry/web-analytics/page?path=/${"x".repeat(600)}`],
		[Acquisition, "/api/telemetry/web-analytics/acquisition?range=%27"],
		[Audience, "/api/telemetry/web-analytics/audience?range=1h"],
		[Visitors, "/api/telemetry/web-analytics/visitors?range=0"],
		[Visitors, "/api/telemetry/web-analytics/visitors?country=de"],
		[Visitors, "/api/telemetry/web-analytics/visitors?day=2026-02-30"],
		[Visitors, "/api/telemetry/web-analytics/visitors?bounced=yes"],
		[Visitors, `/api/telemetry/web-analytics/visitors?referrer=${"x".repeat(600)}`],
		[Visitors, "/api/telemetry/web-analytics/visitors?utm_source=a%00b"],
		[Page, "/api/telemetry/web-analytics/page?path=/&sort=price"],
		[Timeline, "/api/telemetry/web-analytics/timeline"],
		[Timeline, "/api/telemetry/web-analytics/timeline?kind=user&value=x"],
		[Timeline, "/api/telemetry/web-analytics/timeline?kind=visitor&value=jane@example.com"],
		[Timeline, "/api/telemetry/web-analytics/timeline?kind=session&value=%27%20OR%201"],
		[Timeline, "/api/telemetry/web-analytics/timeline?kind=fingerprint&value=0123456789abcdef"],
		[Timeline, "/api/telemetry/web-analytics/timeline?kind=ip&value=203.0.113.0/16"],
		[Timeline, "/api/telemetry/web-analytics/timeline?kind=ip&value=not-an-ip"],
	] as const)("%#: answers 400 and reads nothing", async (route, path) => {
		expect((await call(route, path)).status).toBe(400);
		expect(reads).toHaveLength(0);
	});
});

describe("timelines", () => {
	it("joins a visitor's sessions through certain links, bounded", async () => {
		replies.push({ match: /FROM tenant_db\.shield360_web_identity_links/, rows: [{ kind: "session", value: SESSION, rank: 3, firstSeen: 1, lastSeen: 2 }, { kind: "ip", value: "203.0.113.0/24", rank: 1, firstSeen: 1, lastSeen: 2 }] });
		const res = await call(Timeline, `/api/telemetry/web-analytics/timeline?kind=visitor&value=${VISITOR}&range=90d`);
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.identifiers.map((i: Row) => `${i.kind}:${i.confidence}`)).toEqual(["session:certain", "ip:low"]);
		expect(data.security).toBeNull();
		const timeline = reads.find((r) => r.sql.includes("shield360_web_page_views"));
		expect(Object.values(timeline!.params)).toContainEqual([SESSION]);
		expect(timeline!.sql).toMatch(/LIMIT 300\s*$/);
	});

	it("keeps full addresses for roles that see them", async () => {
		const res = await call(Timeline, "/api/telemetry/web-analytics/timeline?kind=ip&value=203.0.113.7");
		expect(res.status).toBe(403);
		expect(reads).toHaveLength(0);
		expect((await call(Timeline, "/api/telemetry/web-analytics/timeline?kind=fingerprint&value=0123456789abcdef&ip=203.0.113.7")).status).toBe(403);
	});

	it("shows a network's page views without Edge or RASP rows to a role without the runtime-protection view", async () => {
		const { data } = await (await call(Timeline, "/api/telemetry/web-analytics/timeline?kind=ip&value=203.0.113.0/24")).json();
		expect(data.security).toBeNull();
		expect(data.securityHidden).toBe(true);
		expect(reads.some((r) => r.sql.includes("shield360.edge"))).toBe(false);
		expect(collectorReads).toHaveLength(0);
	});

	it("joins Edge requests and RASP findings for an address, read-only and bounded", async () => {
		as(SECURITY);
		replies.push({ match: /shield360\.edge\.client\.ip/, rows: [{ at: 5, traceId: "t1", method: "GET", route: "/pay", status: 403, findings: ["waf.sqli"], attacks: [], kind: "browser", country: "DE" }] });
		const res = await call(Timeline, "/api/telemetry/web-analytics/timeline?kind=ip&value=203.0.113.7&range=24h");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.security.edge).toHaveLength(1);
		expect(data.security.rasp).toHaveLength(1);
		const edge = reads.find((r) => r.sql.includes("shield360.edge.client.ip"))!;
		expect(edge.sql).toContain("FROM tenant_db.otel_traces");
		expect(Object.values(edge.params)).toContain("203.0.113.7");
		expect(collectorReads[0].query).toContain("database_config_id = 'cfg_a'");
		expect(collectorReads[0].query).not.toMatch(/\b(INSERT|ALTER|DELETE)\b/);
		expect(Object.values(collectorReads[0].params)).toContainEqual(["t1"]);
	});
});

describe("visitors", () => {
	it("groups by networks for a role that does not see full addresses", async () => {
		const res = await call(Visitors, "/api/telemetry/web-analytics/visitors");
		expect((await res.json()).data.clientIps).toBe(false);
		expect(reads[0].sql).toContain("any(client_network) AS ipv");
		as(SECURITY);
		reads.length = 0;
		await call(Visitors, "/api/telemetry/web-analytics/visitors");
		expect(reads[0].sql).toContain("if(client_ip != '', client_ip, client_network)");
	});

	it("names the malformed filter in the 400", async () => {
		const res = await call(Visitors, "/api/telemetry/web-analytics/visitors?day=tomorrow");
		expect(res.status).toBe(400);
		expect((await res.json()).field).toBe("day");
	});

	it("narrows by a drill filter, bound as parameters in the caller's own scope, and echoes it", async () => {
		tenant.id = "cfg_z";
		const res = await call(Visitors, "/api/telemetry/web-analytics/visitors?range=30d&referrer=&utm_campaign=spring%27--&country=DE&day=2026-11-08&bounced=1");
		expect(res.status).toBe(200);
		expect((await res.json()).data.filter).toEqual({ referrer: "", utm_campaign: "spring'--", country: "DE", day: "2026-11-08", bounced: true });
		expect(reads).toHaveLength(1);
		const [read] = reads;
		expect(read.tenantId).toBe("cfg_z");
		expect(read.sql).toContain("session_id IN (SELECT session_id FROM tenant_db.shield360_web_page_views WHERE database_config_id = {p");
		expect(read.sql).not.toContain("spring'");
		expect(read.sql).toContain("HAVING pv = 1");
		expect(Object.values(read.params)).toEqual(expect.arrayContaining(["cfg_z", "project_cfg_z", "", "spring'--", "DE", "2026-11-08"]));
		expect(read.sql).toMatch(/LIMIT 100\s*$/);
	});
});

describe("page sessions order", () => {
	it("reads a page's sessions in the order a tile asked for", async () => {
		const res = await call(Page, "/api/telemetry/web-analytics/page?path=/pricing&sort=engaged");
		expect(res.status).toBe(200);
		expect((await res.json()).data.sort).toBe("engaged");
		expect(reads.some((r) => r.sql.includes("ORDER BY engaged DESC, startedAt DESC LIMIT 50"))).toBe(true);
	});
});
