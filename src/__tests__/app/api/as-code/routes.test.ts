import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: configuration as code — the routes the Terraform provider calls
 * with a project API key. The middleware lets a key reach /api/as-code/ and
 * nothing new beside it; each route checks the key creator's permission; the
 * project and database config acted on are the key's own (resolved by the
 * real alertScope), whatever the body or query names; malformed JSON is a 400.
 */
const mockPrisma = {
	databaseConfig: {
		findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
			where.id === "cfg_b" ? { projectId: "proj_b", project: { organisationId: "org_b" } } : { projectId: "proj_a", project: { organisationId: "org_a" } }
		),
	},
	user: { findUnique: jest.fn(async () => ({ email: "owner@example.com" })) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn(async () => [null, { createdByUserId: "user_key_owner", databaseConfigId: "cfg_b" }]) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "api_key", actorId: "key_1", organisationId: "org_b" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/alerts/service", () => ({ createRule: jest.fn(), getRule: jest.fn(), updateRule: jest.fn(), deleteRule: jest.fn() }));
jest.mock("@/lib/slo/store", () => ({ createSlo: jest.fn(), sloDefinition: jest.fn(), updateSlo: jest.fn(), deleteSlo: jest.fn() }));
jest.mock("@/lib/platform/manage-dashboard/definition", () => ({
	createDashboardDefinition: jest.fn(),
	readDashboardDefinition: jest.fn(),
	replaceDashboardDefinition: jest.fn(),
	deleteDashboardDefinition: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Rules from "@/app/api/as-code/alert-rules/route";
import * as Rule from "@/app/api/as-code/alert-rules/[id]/route";
import * as Slos from "@/app/api/as-code/slos/route";
import * as Slo from "@/app/api/as-code/slos/[id]/route";
import * as Dashboards from "@/app/api/as-code/dashboards/route";
import * as Dashboard from "@/app/api/as-code/dashboards/[id]/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { createRule, deleteRule, getRule, updateRule } from "@/lib/alerts/service";
import { createSlo, sloDefinition, updateSlo } from "@/lib/slo/store";
import { createDashboardDefinition, readDashboardDefinition, replaceDashboardDefinition } from "@/lib/platform/manage-dashboard/definition";
import { AlertError } from "@/lib/alerts/scope";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN } from "@/constants/route";
import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import { moduleForApiPath } from "@/lib/modules/routes";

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
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const asKey = (permissions: string[]) =>
	mocked(currentPrincipal).mockResolvedValue({ kind: "api_key", userId: "user_key_owner", organisationId: "org_b", permissions: new Set(permissions) });

/** A request as the middleware passes it on: the verified key, and the config it is bound to. */
const keyed = (path: string, method = "GET", body?: string, boundTo = "cfg_b") =>
	new Request(`http://localhost${path}`, {
		method,
		headers: { Authorization: "Bearer s360_test_key", [MIDDLEWARE_DATABASE_CONFIG_HEADER]: boundTo, "content-type": "application/json" },
		...(body !== undefined ? { body } : {}),
	});
const params = (id: string) => ({ params: { id } });
const scopeOf = (fn: unknown) => mocked(fn).mock.calls[0][0];

const ALL = ["alerts.read", "alerts.manage", "observability.read", "dashboard.read", "dashboard.create", "dashboard.update", "dashboard.delete"];

beforeEach(() => {
	jest.clearAllMocks();
	asKey(ALL);
	mocked(createRule).mockResolvedValue({ id: "rule_1" });
	mocked(getRule).mockResolvedValue({ id: "rule_1" });
	mocked(updateRule).mockResolvedValue({ id: "rule_1" });
	mocked(createSlo).mockResolvedValue({ id: "slo_1" });
	mocked(sloDefinition).mockResolvedValue({ id: "slo_1" });
	mocked(createDashboardDefinition).mockResolvedValue({ id: "d", definition: {} });
	mocked(readDashboardDefinition).mockResolvedValue({ id: "d", definition: {} });
	mocked(replaceDashboardDefinition).mockResolvedValue({ id: "d", definition: {} });
});

it("lets an API key reach the as-code routes, and no other alerting or dashboard route", () => {
	const reachable = (path: string) => ALLOWED_SHIELD360_ROUTES_WITH_TOKEN.includes(path) || ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((p) => path.startsWith(p));
	for (const path of ["/api/as-code/alert-rules", "/api/as-code/alert-rules/rule_1", "/api/as-code/slos/slo_1", "/api/as-code/dashboards/d"]) {
		expect(reachable(path)).toBe(true);
	}
	for (const path of ["/api/alerting/rules", "/api/alerting/rules/draft", "/api/alerting/channels", "/api/manage-dashboard/board", "/api/api-key", "/api/as-code"]) {
		expect(reachable(path)).toBe(false);
	}
});

it("keeps each kind in the module its screens belong to", () => {
	expect(moduleForApiPath("/api/as-code/alert-rules/rule_1")).toBe("core");
	expect(moduleForApiPath("/api/as-code/slos/slo_1")).toBe("observability");
	expect(moduleForApiPath("/api/as-code/dashboards/d")).toBe("observability");
});

it("acts on the key's own project and environment, whatever the body or query names", async () => {
	const body = JSON.stringify({ name: "x", type: "spend_over", params: {}, projectId: "proj_a", databaseConfigId: "cfg_a" });
	const response = await Rules.POST(keyed("/api/as-code/alert-rules?databaseConfigId=cfg_a", "POST", body));
	expect(response.status).toBe(201);
	expect(scopeOf(createRule)).toEqual(expect.objectContaining({ organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", userId: "user_key_owner" }));

	await Slo.GET(keyed("/api/as-code/slos/slo_1?tenantId=cfg_a"), routeContext(params("slo_1")));
	expect(scopeOf(sloDefinition)).toEqual(expect.objectContaining({ databaseConfigId: "cfg_b", projectId: "proj_b" }));

	await Dashboard.GET(keyed("/api/as-code/dashboards/d?databaseConfigId=cfg_a"), routeContext(params("d")));
	expect(mocked(readDashboardDefinition).mock.calls[0]).toEqual(["d", "cfg_b"]);
});

it("refuses a key bound to a config of another organisation", async () => {
	mocked(currentPrincipal).mockResolvedValue({ kind: "api_key", userId: "user_key_owner", organisationId: "org_b", permissions: new Set(ALL) });
	const { getAPIKeyInfo } = jest.requireMock("@/lib/platform/api-keys");
	mocked(getAPIKeyInfo).mockResolvedValueOnce([null, { createdByUserId: "user_key_owner", databaseConfigId: "cfg_a" }]);
	const response = await Rule.GET(keyed("/api/as-code/alert-rules/rule_1", "GET", undefined, "cfg_a"), routeContext(params("rule_1")));
	expect(response.status).toBe(403);
	expect(getRule).not.toHaveBeenCalled();
});

it("checks the key creator's permission for each change", async () => {
	asKey(["alerts.read", "observability.read", "dashboard.read"]);
	const body = JSON.stringify({ name: "x" });
	const refused = [
		await Rules.POST(keyed("/api/as-code/alert-rules", "POST", body)),
		await Rule.PATCH(keyed("/api/as-code/alert-rules/r", "PATCH", body), routeContext(params("r"))),
		await Rule.DELETE(keyed("/api/as-code/alert-rules/r", "DELETE"), routeContext(params("r"))),
		await Slos.POST(keyed("/api/as-code/slos", "POST", body)),
		await Slo.PATCH(keyed("/api/as-code/slos/s", "PATCH", body), routeContext(params("s"))),
		await Dashboards.POST(keyed("/api/as-code/dashboards", "POST", body)),
		await Dashboard.PUT(keyed("/api/as-code/dashboards/d", "PUT", body), routeContext(params("d"))),
		await Dashboard.DELETE(keyed("/api/as-code/dashboards/d", "DELETE"), routeContext(params("d"))),
	];
	expect(refused.map((r) => r.status)).toEqual(Array(refused.length).fill(403));
	expect(createRule).not.toHaveBeenCalled();
	expect(updateRule).not.toHaveBeenCalled();
	expect(deleteRule).not.toHaveBeenCalled();
	expect(createSlo).not.toHaveBeenCalled();
	expect(createDashboardDefinition).not.toHaveBeenCalled();

	// Reading needs the read permissions only.
	expect((await Rule.GET(keyed("/api/as-code/alert-rules/r"), routeContext(params("r")))).status).toBe(200);
	asKey(["alerts.manage"]);
	expect((await Rule.GET(keyed("/api/as-code/alert-rules/r"), routeContext(params("r")))).status).toBe(403);
	expect((await Dashboard.GET(keyed("/api/as-code/dashboards/d"), routeContext(params("d")))).status).toBe(403);
});

it("answers malformed JSON with 400 before doing anything", async () => {
	const bad = "{not json";
	const responses = [
		await Rules.POST(keyed("/api/as-code/alert-rules", "POST", bad)),
		await Rule.PATCH(keyed("/api/as-code/alert-rules/r", "PATCH", bad), routeContext(params("r"))),
		await Slos.POST(keyed("/api/as-code/slos", "POST", bad)),
		await Slo.PATCH(keyed("/api/as-code/slos/s", "PATCH", bad), routeContext(params("s"))),
		await Dashboards.POST(keyed("/api/as-code/dashboards", "POST", bad)),
		await Dashboard.PUT(keyed("/api/as-code/dashboards/d", "PUT", bad), routeContext(params("d"))),
	];
	expect(responses.map((r) => r.status)).toEqual(Array(responses.length).fill(400));
	expect(createRule).not.toHaveBeenCalled();
	expect(updateSlo).not.toHaveBeenCalled();
	expect(replaceDashboardDefinition).not.toHaveBeenCalled();
});

it("passes a not-found through as 404, so Terraform drops the resource", async () => {
	mocked(getRule).mockRejectedValueOnce(new AlertError("No such alert rule.", 404));
	const response = await Rule.GET(keyed("/api/as-code/alert-rules/gone"), routeContext(params("gone")));
	expect(response.status).toBe(404);
	expect((await response.json()).err).toBe("No such alert rule.");
});

it("refuses a request with no key and no session", async () => {
	mocked(currentPrincipal).mockResolvedValue(null);
	expect((await Rule.GET(new Request("http://localhost/api/as-code/alert-rules/r"), routeContext(params("r")))).status).toBe(401);
});
