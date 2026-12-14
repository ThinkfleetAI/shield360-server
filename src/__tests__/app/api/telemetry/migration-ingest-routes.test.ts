/**
 * @jest-environment node
 *
 * SHIELD: migration and ingest caps routes — each is wrapped in its
 * permission (reads observability.read / dashboard.read; changes
 * dashboard.create or spam_filters.manage, audited); the caller must hold
 * Engineering (403); bodies must be JSON (400) within limits (413) and pass
 * validation (400); caps are read and changed only in the caller's own
 * environment (another's id is 404); rules and SLOs need alerts.manage.
 */
jest.mock("@/lib/access/route-access", () => {
	const wrapped: unknown[] = [];
	return { __wrapped: wrapped, withRouteAccess: (access: unknown, handler: unknown) => (wrapped.push(access), handler) };
});
jest.mock("@/lib/audit/route", () => {
	const audited: unknown[] = [];
	return { __audited: audited, withAudit: (handler: unknown) => (audited.push(handler), handler) };
});
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
const currentPrincipal = jest.fn();
jest.mock("@/lib/rbac/permissions", () => {
	const allows = (grants: Iterable<string>, key: string) => new Set(Array.from(grants)).has(key);
	return { allows, allowsOrganisationWide: (p: { permissions: Iterable<string> }, key: string) => allows(p.permissions, key), currentPrincipal: (...a: unknown[]) => currentPrincipal(...a) };
});
const holdsWorkspace = jest.fn();
jest.mock("@/lib/query-dashboards/server", () => ({ holdsWorkspace: (...a: unknown[]) => holdsWorkspace(...a) }));
const savedViewScope = jest.fn();
jest.mock("@/lib/platform/saved-views/scope", () => ({ savedViewScope: (...a: unknown[]) => savedViewScope(...a) }));
const createQueryDashboard = jest.fn(async () => ({ id: "qd1" }));
jest.mock("@/lib/query-dashboards/store", () => ({ createQueryDashboard: (...a: unknown[]) => (createQueryDashboard as jest.Mock)(...a) }));
const createRule = jest.fn(async (_s: unknown, b: Record<string, unknown>) => ({ id: "r1", name: b.name }));
jest.mock("@/lib/alerts/service", () => ({ createRule: (...a: unknown[]) => (createRule as jest.Mock)(...a) }));
jest.mock("@/lib/alerts/scope", () => ({ alertScope: jest.fn(async () => ({ organisationId: "org1", projectId: "p1", databaseConfigId: "db1", userId: "u1", canManage: true })) }));
jest.mock("@/lib/slo/store", () => ({ createSlo: jest.fn(async () => ({ id: "s1", name: "x" })) }));
jest.mock("@/lib/platform/ingest/sync", () => ({ syncCollectorPipeline: jest.fn(async () => ({ applies: false })) }));

type Row = Record<string, any>;
const caps: Row[] = [];
const matches = (row: Row, where: Row = {}) => Object.entries(where).every(([k, v]) => (v && typeof v === "object" && !(v instanceof Date) ? true : row[k] === v));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		ingestCap: {
			count: jest.fn(async ({ where }: { where: Row }) => caps.filter((r) => matches(r, where)).length),
			findMany: jest.fn(async ({ where }: { where: Row }) => caps.filter((r) => matches(r, where))),
			create: jest.fn(async ({ data }: { data: Row }) => {
				const row = { id: `cap${caps.length + 1}aaaaaa`, createdAt: new Date(), updatedAt: new Date(), ...data };
				caps.push(row);
				return { id: row.id };
			}),
			updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
				const hit = caps.filter((r) => matches(r, where));
				for (const r of hit) Object.assign(r, data);
				return { count: hit.length };
			}),
			deleteMany: jest.fn(async ({ where }: { where: Row }) => {
				const before = caps.length;
				for (let i = caps.length - 1; i >= 0; i--) if (matches(caps[i], where)) caps.splice(i, 1);
				return { count: before - caps.length };
			}),
		},
		ingestLabelRule: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0), create: jest.fn(async () => ({ id: "lbl1aaaaaa" })) },
		ingestUsageDay: { findMany: jest.fn(async () => [{ day: new Date("2026-11-02T00:00:00Z"), signal: "spans", service: "web", received: BigInt(10), kept: BigInt(8), capped: BigInt(2), sampled: BigInt(0), labelsDropped: BigInt(0), bytes: BigInt(0) }]) },
	},
}));

import * as preview from "@/app/api/telemetry/migration/preview/route";
import * as pull from "@/app/api/telemetry/migration/datadog/route";
import * as ai from "@/app/api/telemetry/migration/ai/route";
import * as importRoute from "@/app/api/telemetry/migration/import/route";
import * as capsRoute from "@/app/api/telemetry/ingest/caps/route";
import * as capRoute from "@/app/api/telemetry/ingest/caps/[id]/route";
import * as labels from "@/app/api/telemetry/ingest/labels/route";
import * as usage from "@/app/api/telemetry/ingest/usage/route";
import * as cardinality from "@/app/api/telemetry/ingest/cardinality/route";
import * as routeAccess from "@/lib/access/route-access";
import * as audit from "@/lib/audit/route";
import { resetIngestControlCaches } from "@/lib/ingest-controls/store";

const ENGINEERING = ["dashboard.read", "dashboard.create", "alerts.manage", "spam_filters.manage", "observability.read"];
const as = (org: string, db: string, permissions = ENGINEERING, holds = true) => {
	currentPrincipal.mockResolvedValue({ userId: `u-${org}`, organisationId: org, roleKey: "custom", permissions: new Set(permissions) });
	holdsWorkspace.mockResolvedValue(holds);
	savedViewScope.mockResolvedValue({ organisationId: org, projectId: `p-${org}`, databaseConfigId: db, userId: `u-${org}` });
};
const req = (url: string, method = "POST", body?: string) => new Request(`http://x${url}`, { method, body, headers: { "content-type": "application/json" } });
const doc = JSON.stringify({ title: "Web", widgets: [{ definition: { type: "timeseries", title: "Load", requests: [{ q: "avg:system.load.1{*}" }] } }] });
const monitor = JSON.stringify({ name: "Load", type: "metric alert", query: "avg(last_5m):avg:system.load.1{*} > 4" });

beforeEach(() => {
	caps.length = 0;
	resetIngestControlCaches();
	jest.clearAllMocks();
});

describe("wrappers", () => {
	it("every route checks its permission and every change is audited", () => {
		const wrapped = (routeAccess as unknown as { __wrapped: unknown[] }).__wrapped;
		expect(wrapped).toEqual(expect.arrayContaining(["dashboard.read", "dashboard.create", "spam_filters.manage", "observability.read"]));
		// preview + pull are reads; ai, import, caps POST/PUT/DELETE and labels POST are audited.
		expect((audit as unknown as { __audited: unknown[] }).__audited.length).toBeGreaterThanOrEqual(6);
	});
});

describe("migration routes", () => {
	it("previews an export for an Engineering member", async () => {
		as("org1", "db1");
		const res = await preview.POST(req("/api/telemetry/migration/preview", "POST", JSON.stringify({ document: doc })));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.plan.dashboards[0].panels[0].queries[0].expr).toBe("avg(system_cpu_load_average_1m)");
		expect(body.data.collectorConfig).toContain("otlphttp/shield360");
	});

	it("refuses callers without Engineering, malformed JSON, oversized bodies and bad exports", async () => {
		as("org1", "db1", ENGINEERING, false);
		expect((await preview.POST(req("/api/telemetry/migration/preview", "POST", JSON.stringify({ document: doc })))).status).toBe(403);
		as("org1", "db1");
		expect((await preview.POST(req("/api/telemetry/migration/preview", "POST", "{nope"))).status).toBe(400);
		expect((await preview.POST(req("/api/telemetry/migration/preview", "POST", JSON.stringify({ document: "[1,2" })))).status).toBe(400);
		expect((await preview.POST(req("/api/telemetry/migration/preview", "POST", JSON.stringify({ document: "x".repeat(6 * 1024 * 1024) })))).status).toBe(413);
		currentPrincipal.mockResolvedValue(null);
		expect((await preview.POST(req("/api/telemetry/migration/preview", "POST", JSON.stringify({ document: doc })))).status).toBe(401);
	});

	it("refuses a pull to a host that is not Datadog's before reaching anything", async () => {
		as("org1", "db1");
		const res = await pull.POST(req("/api/telemetry/migration/datadog", "POST", JSON.stringify({ site: "attacker.example", apiKey: "a".repeat(32), appKey: "b".repeat(40) })));
		expect(res.status).toBe(400);
		expect(JSON.stringify(await res.json())).not.toContain("a".repeat(32));
	});

	it("validates AI requests before running anything", async () => {
		as("org1", "db1");
		expect((await ai.POST(req("/api/telemetry/migration/ai", "POST", JSON.stringify({ items: [] })))).status).toBe(400);
	});

	it("imports into the caller's environment and Engineering; rules need alerts.manage", async () => {
		as("org1", "db1");
		const both = JSON.stringify([JSON.parse(doc), JSON.parse(monitor)]);
		const res = await importRoute.POST(req("/api/telemetry/migration/import", "POST", JSON.stringify({ document: both, selection: { dashboards: ["dd-0"], monitors: ["mon-0"] } })));
		expect(res.status).toBe(201);
		expect(createQueryDashboard).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "db1", organisationId: "org1" }), "engineering", expect.any(Object));
		expect(createRule).toHaveBeenCalledTimes(1);

		as("org1", "db1", ["dashboard.create"]);
		const limited = await importRoute.POST(req("/api/telemetry/migration/import", "POST", JSON.stringify({ document: both, selection: { dashboards: ["dd-0"], monitors: ["mon-0"] } })));
		const body = await limited.json();
		expect(body.data.failed[0].reason).toMatch(/manage alerts/);
		expect(createRule).toHaveBeenCalledTimes(1);
	});
});

describe("ingest caps routes", () => {
	it("creates a cap with a 400 for bad input and a 403 outside Engineering", async () => {
		as("org1", "db1");
		expect((await capsRoute.POST(req("/api/telemetry/ingest/caps", "POST", "{x"))).status).toBe(400);
		expect((await capsRoute.POST(req("/api/telemetry/ingest/caps", "POST", JSON.stringify({ signal: "events" })))).status).toBe(400);
		expect((await capsRoute.POST(req("/api/telemetry/ingest/caps", "POST", JSON.stringify({ signal: "logs" })))).status).toBe(400);
		const ok = await capsRoute.POST(req("/api/telemetry/ingest/caps", "POST", JSON.stringify({ signal: "logs", dailyLimit: 1000 })));
		expect(ok.status).toBe(201);
		expect(caps[0]).toMatchObject({ databaseConfigId: "db1", organisationId: "org1", dailyLimit: BigInt(1000), signal: "logs" });
		as("org1", "db1", ENGINEERING, false);
		expect((await capsRoute.POST(req("/api/telemetry/ingest/caps", "POST", JSON.stringify({ signal: "logs", dailyLimit: 5 })))).status).toBe(403);
	});

	it("never changes another environment's cap", async () => {
		as("org1", "db1");
		await capsRoute.POST(req("/api/telemetry/ingest/caps", "POST", JSON.stringify({ signal: "spans", dailyLimit: 10 })));
		const id = caps[0].id;
		as("org2", "db2");
		expect((await capRoute.PUT(req(`/api/telemetry/ingest/caps/${id}`, "PUT", JSON.stringify({ signal: "spans", dailyLimit: 99 })), { params: Promise.resolve({ id }) })).status).toBe(404);
		expect((await capRoute.DELETE(req(`/api/telemetry/ingest/caps/${id}`, "DELETE"), { params: Promise.resolve({ id }) })).status).toBe(404);
		expect(caps[0].dailyLimit).toBe(BigInt(10));
		expect((await capRoute.DELETE(req("/api/telemetry/ingest/caps/BAD!", "DELETE"), { params: Promise.resolve({ id: "BAD!" }) })).status).toBe(400);
	});

	it("refuses a label rule on what Shield360 needs", async () => {
		as("org1", "db1");
		expect((await labels.POST(req("/api/telemetry/ingest/labels", "POST", JSON.stringify({ signal: "metrics", label: "service.name" })))).status).toBe(400);
		expect((await labels.POST(req("/api/telemetry/ingest/labels", "POST", JSON.stringify({ signal: "metrics", label: "user.id", metric: "http.server.duration" })))).status).toBe(201);
	});

	it("reads the usage meter in the caller's environment", async () => {
		as("org1", "db1");
		const res = await usage.GET(req("/api/telemetry/ingest/usage", "GET"));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.signals).toHaveLength(3);
		as("org1", "db1", ENGINEERING, false);
		expect((await usage.GET(req("/api/telemetry/ingest/usage", "GET"))).status).toBe(403);
	});

	it("refuses a malformed metric name for the cardinality view", async () => {
		as("org1", "db1");
		expect((await cardinality.GET(req("/api/telemetry/ingest/cardinality?metric=a%20b", "GET"))).status).toBe(400);
	});
});
