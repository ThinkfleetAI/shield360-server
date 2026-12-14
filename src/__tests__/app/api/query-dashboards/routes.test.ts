/**
 * @jest-environment node
 *
 * SHIELD: query dashboards routes — reading needs dashboard.read and changing
 * needs dashboard.create/.update/.delete, audited; malformed JSON and bad
 * definitions are 400 before anything is stored; a dashboard belongs to one
 * environment (organization and project) and one workspace, and is not found
 * from any other; the caller must hold the workspace; saves are versioned.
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
jest.mock("@/lib/workspaces/groups", () => ({ groupWorkspacesFor: jest.fn(async () => []) }));
jest.mock("@/lib/modules/entitlements", () => ({ modulesEnforced: () => false, holdsModule: jest.fn(async () => true) }));
const resolveCollectorTenant = jest.fn();
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: (...a: unknown[]) => resolveCollectorTenant(...a) }));

type Row = Record<string, any>;
const rows: Row[] = [];
const matches = (row: Row, where: Row = {}) => Object.entries(where).every(([k, v]) => row[k] === v);
const CONFIGS: Record<string, { projectId: string; project: { organisationId: string } }> = {
	db1: { projectId: "proj1", project: { organisationId: "org1" } },
	db2: { projectId: "proj2", project: { organisationId: "org2" } },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => CONFIGS[where.id] ?? null) },
		queryDashboard: {
			findMany: jest.fn(async ({ where }: { where: Row }) => rows.filter((r) => matches(r, where))),
			findFirst: jest.fn(async ({ where }: { where: Row }) => rows.find((r) => matches(r, where)) ?? null),
			count: jest.fn(async ({ where }: { where: Row }) => rows.filter((r) => matches(r, where)).length),
			create: jest.fn(async ({ data }: { data: Row }) => {
				const row = { id: `qd${rows.length + 1}`, version: 1, createdAt: new Date(), updatedAt: new Date(), ...data };
				rows.push(row);
				return row;
			}),
			updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
				const hit = rows.filter((r) => matches(r, where));
				for (const r of hit) Object.assign(r, { ...data, version: r.version + 1, updatedAt: new Date() });
				return { count: hit.length };
			}),
			deleteMany: jest.fn(async ({ where }: { where: Row }) => {
				const before = rows.length;
				for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i], where)) rows.splice(i, 1);
				return { count: before - rows.length };
			}),
		},
	},
}));

import * as list from "@/app/api/query-dashboards/route";
import * as one from "@/app/api/query-dashboards/[id]/route";
import * as panels from "@/app/api/query-dashboards/[id]/panels/route";
import * as routeAccess from "@/lib/access/route-access";
import * as audit from "@/lib/audit/route";
import { DEFAULT_OPTIONS } from "@/lib/query-dashboards/definition";

const SECURITY = ["workspace.security", "compliance.dataprotection.view", "dashboard.read", "dashboard.create", "dashboard.update", "dashboard.delete"];
const as = (org: string, db: string, permissions = SECURITY) => {
	currentPrincipal.mockResolvedValue({ userId: `u-${org}`, organisationId: org, roleKey: "custom", permissions: new Set(permissions) });
	resolveCollectorTenant.mockResolvedValue([null, db]);
};
const req = (url: string, method = "GET", body?: string) => new Request(`http://x${url}`, { method, body, headers: { "content-type": "application/json" } });
const ctx = (id: string) => ({ params: { id } });

const panel = (over: Row = {}) => ({
	id: "p1",
	title: "WAF",
	description: "",
	type: "query",
	viz: "timeseries",
	query: { queries: [{ name: "A", type: "promql", expr: 'sum(increase(edge_events_total{category="waf"}[5m]))' }], formulas: [] },
	options: { ...DEFAULT_OPTIONS },
	timeOverride: null,
	grid: { x: 0, y: 0, w: 6, h: 9 },
	...over,
});

async function create(body: Row = {}) {
	const res = await (list.POST as any)(req("/api/query-dashboards", "POST", JSON.stringify({ workspace: "security", title: "Edge", definition: { panels: [panel()] }, ...body })));
	return { status: res.status, body: await res.json() };
}

beforeEach(() => {
	rows.length = 0;
	as("org1", "db1");
});

it("reads with dashboard.read and changes with dashboard.create/update/delete, every change audited", () => {
	expect((routeAccess as unknown as { __wrapped: unknown[] }).__wrapped).toEqual(["dashboard.read", "dashboard.create", "dashboard.read", "dashboard.update", "dashboard.delete", "dashboard.update"]);
	expect((audit as unknown as { __audited: unknown[] }).__audited).toHaveLength(4);
});

it("answers malformed JSON, a missing workspace and a bad id with 400, storing nothing", async () => {
	expect((await (list.POST as any)(req("/api/query-dashboards", "POST", "{nope"))).status).toBe(400);
	expect((await (list.POST as any)(req("/api/query-dashboards", "POST", JSON.stringify({ title: "x" })))).status).toBe(400);
	expect((await (one.PUT as any)(req("/api/query-dashboards/x", "PUT", "[1]"), ctx("x"))).status).toBe(400);
	expect((await (one.DELETE as any)(req("/api/query-dashboards/..%2F?workspace=security", "DELETE"), ctx("../x"))).status).toBe(400);
	expect((await (list.GET as any)(req("/api/query-dashboards?workspace=everything"))).status).toBe(400);
	expect(rows).toHaveLength(0);
});

it("validates the definition with the query engine before saving: a bad panel is a 400 naming it", async () => {
	const bad = await create({ definition: { panels: [panel({ query: { queries: [{ name: "A", type: "promql", expr: "rate(edge_events_total[5m:1m])" }], formulas: [] } })] } });
	expect(bad.status).toBe(400);
	expect(bad.body).toMatchObject({ code: "panel", panel: "p1" });
	const unknownField = await create({ definition: { panels: [panel()], organisationId: "org2" } });
	expect(unknownField.status).toBe(400);
	expect(rows).toHaveLength(0);
});

it("creates in the caller's environment and workspace, and lists only that workspace's dashboards", async () => {
	const made = await create();
	expect(made.status).toBe(201);
	expect(rows[0]).toMatchObject({ organisationId: "org1", projectId: "proj1", databaseConfigId: "db1", workspace: "security", createdByUserId: "u-org1" });
	const res = await (list.GET as any)(req("/api/query-dashboards?workspace=security"));
	const body = await res.json();
	expect(body.data.dashboards.map((d: Row) => d.id)).toEqual([made.body.data.id]);
	expect(body.data).toMatchObject({ canCreate: true, canEdit: true, canDelete: true });
	// The same environment's Engineering list does not show it (and Engineering is not held here: 403).
	expect((await (list.GET as any)(req("/api/query-dashboards?workspace=engineering"))).status).toBe(403);
});

it("refuses a workspace the caller does not hold, reading nothing", async () => {
	const res = await (list.POST as any)(req("/api/query-dashboards", "POST", JSON.stringify({ workspace: "finance", title: "Spend" })));
	expect(res.status).toBe(403);
	expect(rows).toHaveLength(0);
});

it("tells the list what the caller's role may do", async () => {
	as("org1", "db1", ["workspace.security", "dashboard.read"]);
	const body = await (await (list.GET as any)(req("/api/query-dashboards?workspace=security"))).json();
	expect(body.data).toMatchObject({ canCreate: false, canEdit: false, canDelete: false });
});

describe("another organization", () => {
	it("cannot read, save, add to or delete a dashboard: it is not found in their environment", async () => {
		const { body } = await create();
		const id = body.data.id;
		as("org2", "db2");
		expect((await (one.GET as any)(req(`/api/query-dashboards/${id}?workspace=security`), ctx(id))).status).toBe(404);
		const put = await (one.PUT as any)(req(`/api/query-dashboards/${id}`, "PUT", JSON.stringify({ workspace: "security", title: "Mine", definition: { panels: [] }, version: 1 })), ctx(id));
		expect(put.status).toBe(404);
		expect((await (panels.POST as any)(req(`/api/query-dashboards/${id}/panels`, "POST", JSON.stringify({ workspace: "security", panel: panel() })), ctx(id))).status).toBe(404);
		expect((await (one.DELETE as any)(req(`/api/query-dashboards/${id}?workspace=security`, "DELETE"), ctx(id))).status).toBe(404);
		expect(rows[0]).toMatchObject({ title: "Edge", organisationId: "org1", version: 1 });
	});

	it("cannot reach it through a database config of another organization either", async () => {
		await create();
		// org2 signed in, but the session resolves to org1's environment.
		as("org2", "db1");
		expect((await (list.GET as any)(req("/api/query-dashboards?workspace=security"))).status).toBe(403);
	});

	it("is not found from another workspace of the same environment", async () => {
		const { body } = await create();
		as("org1", "db1", [...SECURITY, "workspace.finance", "finance.read"]);
		const res = await (one.GET as any)(req(`/api/query-dashboards/${body.data.id}?workspace=finance`), ctx(body.data.id));
		expect(res.status).toBe(404);
	});
});

describe("saving", () => {
	it("saves the layout as arranged and moves the version on; a stale version is a 409", async () => {
		const { body } = await create();
		const id = body.data.id;
		const moved = { panels: [panel({ grid: { x: 6, y: 3, w: 6, h: 12 } }), panel({ id: "p2", viz: "stat", grid: { x: 0, y: 0, w: 4, h: 6 } })] };
		const ok = await (one.PUT as any)(req(`/api/query-dashboards/${id}`, "PUT", JSON.stringify({ workspace: "security", title: "Edge", description: "", definition: moved, version: 1 })), ctx(id));
		expect(ok.status).toBe(200);
		const saved = (await ok.json()).data;
		expect(saved.version).toBe(2);
		expect(saved.definition.panels.map((p: Row) => [p.id, p.grid])).toEqual([
			["p1", { x: 6, y: 3, w: 6, h: 12 }],
			["p2", { x: 0, y: 0, w: 4, h: 6 }],
		]);
		const stale = await (one.PUT as any)(req(`/api/query-dashboards/${id}`, "PUT", JSON.stringify({ workspace: "security", title: "Edge", definition: { panels: [] }, version: 1 })), ctx(id));
		expect(stale.status).toBe(409);
		expect(rows[0].definition.panels).toHaveLength(2);
	});

	it("needs the version it is based on", async () => {
		const { body } = await create();
		const res = await (one.PUT as any)(req(`/api/query-dashboards/${body.data.id}`, "PUT", JSON.stringify({ workspace: "security", title: "Edge", definition: { panels: [] } })), ctx(body.data.id));
		expect(res.status).toBe(400);
	});

	it("adds a panel from a Query page below the others, with the engine's checks", async () => {
		const { body } = await create();
		const id = body.data.id;
		const added = await (panels.POST as any)(req(`/api/query-dashboards/${id}/panels`, "POST", JSON.stringify({ workspace: "security", panel: panel({ title: "Again" }) })), ctx(id));
		expect(added.status).toBe(200);
		const def = (await added.json()).data.definition;
		expect(def.panels).toHaveLength(2);
		expect(def.panels[1].id).not.toBe("p1");
		expect(def.panels[1].grid).toEqual({ x: 6, y: 0, w: 6, h: 9 });
		const bad = await (panels.POST as any)(req(`/api/query-dashboards/${id}/panels`, "POST", JSON.stringify({ workspace: "security", panel: panel({ query: { queries: [{ name: "A", expr: "sum(" }], formulas: [] } }) })), ctx(id));
		expect(bad.status).toBe(400);
	});

	it("deletes only within the caller's environment and workspace", async () => {
		const { body } = await create();
		const res = await (one.DELETE as any)(req(`/api/query-dashboards/${body.data.id}?workspace=security`, "DELETE"), ctx(body.data.id));
		expect(res.status).toBe(200);
		expect(rows).toHaveLength(0);
	});
});

describe("starter dashboards", () => {
	it("are created on demand, once per workspace", async () => {
		expect(rows).toHaveLength(0);
		const first = await (list.POST as any)(req("/api/query-dashboards", "POST", JSON.stringify({ workspace: "security", starter: true })));
		expect(first.status).toBe(201);
		const made = (await first.json()).data;
		expect(made).toMatchObject({ starter: true, workspace: "security" });
		expect(made.definition.panels.length).toBeGreaterThan(0);
		const again = await (list.POST as any)(req("/api/query-dashboards", "POST", JSON.stringify({ workspace: "security", starter: true })));
		expect((await again.json()).data.id).toBe(made.id);
		expect(rows).toHaveLength(1);
	});
});
