/**
 * @jest-environment node
 *
 * SHIELD: NVIDIA OpenShell — GET /api/openshell/decisions. Reading takes
 * provenance.read (sandbox decisions are agent activity); the database read
 * is the key's own (or the session's current one), never one a parameter
 * names; filter values are bound parameters or from fixed lists; a bad window
 * is refused before anything is read.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn(async () => [null, { createdByUserId: "user_key_owner", databaseConfigId: "cfg_b" }]) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "api_key", actorId: "key_1", organisationId: "org_b" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockQuery = jest.fn();
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async (id: string) => ({ table: `db_${id}.otel_traces`, where: "1 = 1" })),
	queryScopedTracesSql: (...a: unknown[]) => mockQuery(...a),
}));

import * as Route from "@/app/api/openshell/decisions/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN } from "@/constants/route";
import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import { openShellWhere, parseOpenShellFilters, parseOpenShellWindow, toDecisionRow } from "@/lib/platform/openshell/queries";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const asKey = (permissions: string[]) =>
	mocked(currentPrincipal).mockResolvedValue({ kind: "api_key", userId: "user_key_owner", organisationId: "org_b", permissions: new Set(permissions) });
const keyed = (path: string, boundTo = "cfg_b") =>
	new Request(`http://localhost${path}`, { method: "GET", headers: { Authorization: "Bearer s360_test_key", [MIDDLEWARE_DATABASE_CONFIG_HEADER]: boundTo } });

const ROW = {
	time: "2026-10-23 19:29:51.563000000",
	span_name: "openshell.http",
	cls: "http",
	decision: "deny",
	severity: "medium",
	destination_host: "api.github.com",
	destination_port: "443",
	http_method: "POST",
	http_path: "",
	executable: "",
	agent: "sleep",
	policy_rule: "github_readonly",
	policy_engine: "l7",
	sandbox_id: "6b285808-0c37-403b-afc2-aebbf29481a0",
	sandbox_name: "agent1",
	host_name: "dev-laptop",
	version: "0.1.5",
	ocsf_version: "1.8.0",
};

beforeEach(() => {
	jest.clearAllMocks();
	asKey(["provenance.read"]);
	mockQuery.mockImplementation(async (sql: string) => {
		if (sql.includes("count() AS total")) return { data: [{ total: 30, allowed: 18, denied: 10, policy_changes: 1, sandboxes: 1 }] };
		if (sql.includes("GROUP BY destination")) return { data: [{ destination: "httpbin.org:443", n: 3 }] };
		return { data: [ROW] };
	});
});

it("is reachable with an API key", () => {
	expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).toContain("/api/openshell/decisions");
});

it("reads the key's own database, whatever the parameters name", async () => {
	const response = await Route.GET(keyed("/api/openshell/decisions?databaseConfigId=cfg_a&decision=deny&sandbox=agent1"));
	expect(response.status).toBe(200);
	const body = (await response.json()) as any;
	expect(body.data.rows[0]).toMatchObject({ decision: "deny", destinationHost: "api.github.com", destinationPort: 443, policyRule: "github_readonly", sandboxName: "agent1" });
	expect(body.data.summary).toMatchObject({ total: 30, denied: 10, policyChanges: 1, topDenied: [{ destination: "httpbin.org:443", count: 3 }] });
	expect(mockQuery).toHaveBeenCalled();
	for (const [sql, , tenant, options] of mockQuery.mock.calls) {
		expect(tenant).toBe("cfg_b");
		expect(sql).toContain("db_cfg_b.otel_traces");
		expect(sql).not.toContain("cfg_a");
		expect(options.query_params).toMatchObject({ decision: "deny", sandbox: "agent1" });
	}
});

it("refuses a key whose creator may not read agent activity", async () => {
	asKey(["inventory.read"]);
	expect((await Route.GET(keyed("/api/openshell/decisions"))).status).toBe(403);
	expect(mockQuery).not.toHaveBeenCalled();
});

it("refuses a bad window before reading anything", async () => {
	expect((await Route.GET(keyed("/api/openshell/decisions?start=2026-10-02&end=2026-10-01"))).status).toBe(400);
	expect((await Route.GET(keyed("/api/openshell/decisions?start=nope"))).status).toBe(400);
	expect((await Route.GET(keyed("/api/openshell/decisions?start=2026-01-01&end=2026-10-01"))).status).toBe(400);
	expect(mockQuery).not.toHaveBeenCalled();
});

it("answers 500 without detail when the read fails", async () => {
	mockQuery.mockResolvedValue({ err: "Code: 60. UNKNOWN_TABLE db_cfg_b.otel_traces" });
	const response = await Route.GET(keyed("/api/openshell/decisions"));
	expect(response.status).toBe(500);
	expect(JSON.stringify(await response.json())).not.toContain("UNKNOWN_TABLE");
});

describe("filters", () => {
	it("binds values and drops ones outside the fixed lists", () => {
		const f = parseOpenShellFilters(new URLSearchParams("decision=drop&class=http&sandbox=x'%20OR%201=1--&destination=github"));
		expect(f).toEqual({ decision: undefined, cls: "http", sandbox: undefined, destination: "github", policy: undefined });
		const [, window] = parseOpenShellWindow(new URLSearchParams("start=2026-10-23T00:00:00Z&end=2026-10-23T12:00:00Z"));
		const { where, params } = openShellWhere(window!, { ...f, decision: "deny" });
		expect(where).toContain("{decision:String}");
		expect(where).toContain("{destination:String}");
		expect(where).not.toContain("github");
		expect(params).toMatchObject({ decision: "deny", destination: "github", cls: "http" });
		expect(where).toContain("ServiceName = 'openshell'");
	});

	it("reads a row", () => {
		expect(toDecisionRow({ ...ROW, policy_changed: "true", destination_port: "" })).toMatchObject({ policyChanged: true, destinationPort: 0 });
	});
});
