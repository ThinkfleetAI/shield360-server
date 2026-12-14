const collector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: (...args: unknown[]) => collector(...args), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
const currentPrincipal = jest.fn();
jest.mock("@/lib/rbac/permissions", () => {
	const allows = (grants: Iterable<string>, key: string) => new Set(Array.from(grants)).has(key);
	return {
		allows,
		allowsOrganisationWide: (p: { permissions: Iterable<string> }, key: string) => allows(p.permissions, key),
		currentPrincipal: (...args: unknown[]) => currentPrincipal(...args),
	};
});
jest.mock("@/lib/workspaces/groups", () => ({ groupWorkspacesFor: jest.fn(async () => []) }));
jest.mock("@/lib/modules/entitlements", () => ({ modulesEnforced: () => false, holdsModule: jest.fn(async () => true) }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
const resolveCollectorTenant = jest.fn();
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: (...args: unknown[]) => resolveCollectorTenant(...args) }));
jest.mock("@/lib/platform/telemetry/trace-rollups/reads", () => ({ rollupReadsEnabled: () => false }));

import { handleCatalog, handleQuery } from "@/lib/query/server";
import { clearQueryCache, resetRateLimits } from "@/lib/query/limits";
import { clearCatalogCache } from "@/lib/query/catalog";

const post = (body: string) => new Request("http://localhost/api/query", { method: "POST", body, headers: { "content-type": "application/json" } });

beforeEach(() => {
	jest.clearAllMocks();
	clearQueryCache();
	clearCatalogCache();
	resetRateLimits();
	currentPrincipal.mockResolvedValue({ userId: "u1", organisationId: "org1", roleKey: "custom", permissions: new Set(["workspace.security", "compliance.dataprotection.view"]) });
	resolveCollectorTenant.mockResolvedValue([null, "cfg_org1"]);
	collector.mockResolvedValue({ err: null, data: [] });
});

describe("POST /api/query", () => {
	it("answers 400 for malformed JSON", async () => {
		const res = await handleQuery(post("{not json"));
		expect(res.status).toBe(400);
	});

	it("answers 401 with nobody signed in", async () => {
		currentPrincipal.mockResolvedValue(null);
		const res = await handleQuery(post(JSON.stringify({ queries: [{ name: "A", expr: "x" }] })));
		expect(res.status).toBe(401);
		expect(collector).not.toHaveBeenCalled();
	});

	it("answers 400 naming an unsupported feature, with the query it came from", async () => {
		const res = await handleQuery(post(JSON.stringify({ time: 1_700_000_000, queries: [{ name: "A", expr: "rate(x[5m:1m])" }] })));
		expect(res.status).toBe(400);
		const body = await res.json();
		expect(body).toMatchObject({ code: "unsupported", ref: "A" });
		expect(body.err).toContain("subqueries");
	});

	it("refuses a Security-only person's PromQL over Engineering metrics with 403, reading nothing", async () => {
		const res = await handleQuery(post(JSON.stringify({ time: 1_700_000_000, queries: [{ name: "A", expr: "rate(http_server_requests_total[5m])" }] })));
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe("source_refused");
		expect(collector).not.toHaveBeenCalled();
	});

	it("reads the caller's own data source, with the engine's ClickHouse limits", async () => {
		const res = await handleQuery(post(JSON.stringify({ time: 1_700_000_000, queries: [{ name: "A", expr: "sum(increase(rasp_events_total[5m]))" }] })));
		expect(res.status).toBe(200);
		expect(collector).toHaveBeenCalledTimes(1);
		const [params, kind, tenant] = collector.mock.calls[0];
		expect(kind).toBe("query");
		expect(tenant).toBe("cfg_org1");
		expect(params.clickhouse_settings).toMatchObject({ max_execution_time: 15 });
		expect(Object.values(params.query_params)).toContain("cfg_org1");
	});

	it("turns a ClickHouse limit into a 400 that says what to change, and a failure into 503", async () => {
		collector.mockResolvedValueOnce({ err: "Code: 159. TIMEOUT_EXCEEDED", data: [] });
		const slow = await handleQuery(post(JSON.stringify({ time: 1_700_000_000, queries: [{ name: "A", expr: "sum(increase(rasp_events_total[5m]))" }] })));
		expect(slow.status).toBe(400);
		clearQueryCache();
		collector.mockResolvedValueOnce({ err: "Code: 210. Connection refused", data: [] });
		const down = await handleQuery(post(JSON.stringify({ time: 1_700_000_001, queries: [{ name: "A", expr: "sum(increase(rasp_events_total[5m]))" }] })));
		expect(down.status).toBe(503);
		expect(JSON.stringify(await down.json())).not.toContain("Connection refused");
	});
});

describe("GET /api/query/catalog", () => {
	it("offers only the sources the person may read", async () => {
		const res = await handleCatalog(new Request("http://localhost/api/query/catalog"));
		const body = await res.json();
		expect(body.data.otel).toEqual([]);
		expect(body.data.otelWorkspace).toBeNull();
		const workspaces = new Set(body.data.sources.map((s: { workspace: string }) => s.workspace));
		expect(Array.from(workspaces)).toEqual(["security"]);
		expect(collector).not.toHaveBeenCalled();
	});

	it("refuses an OTel metric's labels to someone who may not read metrics", async () => {
		const res = await handleCatalog(new Request("http://localhost/api/query/catalog?metric=http.server.requests"));
		expect(res.status).toBe(403);
	});
});
