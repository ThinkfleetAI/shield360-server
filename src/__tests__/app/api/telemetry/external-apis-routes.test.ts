/**
 * @jest-environment node
 *
 * SHIELD: external APIs — the routes. Who may read the list and a host (401
 * signed out, 403 without telemetry), who may read and change prices (costs
 * read / costs manage), malformed input refused (400: range, service, host,
 * JSON, price fields), costs left out for a caller who may not see them,
 * prices kept to the caller's own project, and price changes audited.
 */
const { createAlertsDb, model } = require("../../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// No ClickHouse: one Stripe host in every list read, nothing else.
jest.mock("@/lib/apm/read", () => ({
	query: jest.fn(async (_t: string, q: { sql: string }) =>
		q.sql.includes("GROUP BY host, ai")
			? [{ host: "api.stripe.com", ai: 0, provider: "", calls: 100, errors: 1, latency: [1, 2, 3], statuses: [["200"], ["100"]], services: ["billing"], serviceCount: 1, lastSeen: 1, usage: 0 }]
			: []
	),
}));
jest.mock("@/lib/platform/spend/app-cost", () => ({ readAppUsage: jest.fn(async () => []) }));
jest.mock("@/lib/platform/spend/app-cost-rollup", () => ({ appCostExprs: () => ({ cost: "SpanAttributes['gen_ai.usage.cost']", provider: "SpanAttributes['gen_ai.provider.name']" }) }));

import * as List from "@/app/api/telemetry/external-apis/route";
import * as Detail from "@/app/api/telemetry/external-apis/detail/route";
import * as Prices from "@/app/api/telemetry/external-apis/prices/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { query } from "@/lib/apm/read";
import getMessage from "@/constants/messages";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
let db: any;

function as(permissions: string[] | null, organisationId = "org_a") {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_admin", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
}

function req(method: string, path: string, body?: unknown, raw?: string) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
		json: async () => JSON.parse(text),
		text: async () => text,
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request) {
	const response = await handler(request, { params: {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

const put = (body: unknown, raw?: string) => req("PUT", "/api/telemetry/external-apis/prices", body, raw);

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createAlertsDb();
	db.externalApiPrice = model("externalApiPrice", { prefix: "eap", defaults: () => ({ unit: "call", note: "", updatedByUserId: null, createdAt: new Date(), updatedAt: new Date() }) });
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" }, { id: "proj_a2", organisationId: "org_a", name: "A2" }, { id: "proj_b", organisationId: "org_b", name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a2", projectId: "proj_a2" }, { id: "cfg_b", projectId: "proj_b" });
	db.user.rows.push({ id: "user_admin", email: "admin@a.example" });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("permissions", () => {
	it("refuses everyone signed out", async () => {
		as(null);
		for (const [h, r] of [
			[List.GET, req("GET", "/api/telemetry/external-apis")],
			[Detail.GET, req("GET", "/api/telemetry/external-apis/detail?host=api.stripe.com")],
			[Prices.GET, req("GET", "/api/telemetry/external-apis/prices")],
			[Prices.PUT, put({ host: "api.stripe.com", price: 1, unit: "call" })],
			[Prices.DELETE, req("DELETE", "/api/telemetry/external-apis/prices?host=api.stripe.com")],
		] as const) {
			expect((await call(h, r)).status).toBe(401);
		}
	});

	it("needs telemetry to read hosts, costs.read for prices and costs.manage to change them", async () => {
		as(["costs.read"]);
		expect((await call(List.GET, req("GET", "/api/telemetry/external-apis"))).status).toBe(403);
		expect((await call(Detail.GET, req("GET", "/api/telemetry/external-apis/detail?host=api.stripe.com"))).status).toBe(403);
		expect((await call(Prices.GET, req("GET", "/api/telemetry/external-apis/prices"))).status).toBe(200);
		expect((await call(Prices.PUT, put({ host: "api.stripe.com", price: 1, unit: "call" }))).status).toBe(403);
		expect((await call(Prices.DELETE, req("DELETE", "/api/telemetry/external-apis/prices?host=api.stripe.com"))).status).toBe(403);
		as(["observability.read"]);
		expect((await call(List.GET, req("GET", "/api/telemetry/external-apis"))).status).toBe(200);
		expect((await call(Prices.GET, req("GET", "/api/telemetry/external-apis/prices"))).status).toBe(403);
	});

	it("leaves costs out for a caller who may not see them", async () => {
		as(["observability.read"]);
		const { body } = await call(List.GET, req("GET", "/api/telemetry/external-apis"));
		expect(body.data.costs).toBe("denied");
		expect(body.data.canManagePrices).toBe(false);
		expect(body.data.hosts[0].cost).toBeNull();
	});
});

describe("input", () => {
	it("refuses a bad range, service, errors flag or host", async () => {
		for (const path of ["/api/telemetry/external-apis?range=30d", "/api/telemetry/external-apis?service=%00x", "/api/telemetry/external-apis?errors=yes"]) {
			expect(await call(List.GET, req("GET", path))).toMatchObject({ status: 400, body: { err: getMessage().MALFORMED_INPUTS } });
		}
		for (const path of ["/api/telemetry/external-apis/detail", "/api/telemetry/external-apis/detail?host=a%20b", "/api/telemetry/external-apis/detail?host=api.stripe.com&range=7d"]) {
			expect((await call(Detail.GET, req("GET", path))).status).toBe(400);
		}
		expect(query).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and invalid prices", async () => {
		expect(await call(Prices.PUT, put(undefined, "{not json"))).toMatchObject({ status: 400, body: { err: getMessage().EXTERNAL_API_PRICE_INVALID_JSON } });
		for (const [body, field] of [
			[[], "body"],
			[{ host: "not a host", price: 1, unit: "call" }, "host"],
			[{ host: "api.stripe.com", price: -1, unit: "call" }, "price"],
			[{ host: "api.stripe.com", price: 1, unit: "year" }, "unit"],
		] as const) {
			expect(await call(Prices.PUT, put(body))).toMatchObject({ status: 400, body: { err: getMessage().EXTERNAL_API_PRICE_INVALID(field) } });
		}
		expect((await call(Prices.DELETE, req("DELETE", "/api/telemetry/external-apis/prices?host="))).status).toBe(400);
		expect(db.externalApiPrice.rows).toHaveLength(0);
	});
});

describe("prices", () => {
	it("sets, prices the list with and removes a host's price in the caller's project, audited", async () => {
		const saved = await call(Prices.PUT, put({ host: "https://API.Stripe.com/v1", price: 0.25, unit: "call", note: "contract" }));
		expect(saved).toMatchObject({ status: 200, body: { data: { price: { host: "api.stripe.com", price: 0.25, unit: "call", note: "contract" } } } });
		expect(db.externalApiPrice.rows[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", host: "api.stripe.com", updatedByUserId: "user_admin" });
		expect(mocked(writeAuditEvent).mock.calls.some(([e]) => e.action === "external_apis.price.update")).toBe(true);

		const list = await call(List.GET, req("GET", "/api/telemetry/external-apis?range=1h"));
		expect(list.body.data.hosts[0].cost).toEqual({ amount: 25, basis: "rate", estimated: true, price: 0.25, unit: "call" });

		expect((await call(Prices.DELETE, req("DELETE", "/api/telemetry/external-apis/prices?host=api.stripe.com"))).status).toBe(200);
		expect(db.externalApiPrice.rows).toHaveLength(0);
		expect(mocked(writeAuditEvent).mock.calls.some(([e]) => e.action === "external_apis.price.clear")).toBe(true);
		expect((await call(Prices.DELETE, req("DELETE", "/api/telemetry/external-apis/prices?host=api.stripe.com"))).status).toBe(404);
	});

	it("never reads or changes another project's prices", async () => {
		db.externalApiPrice.rows.push({ id: "eap_x", organisationId: "org_a", projectId: "proj_a2", host: "api.stripe.com", price: 9, unit: "call", note: "", updatedAt: new Date(), createdAt: new Date() });
		const listed = await call(Prices.GET, req("GET", "/api/telemetry/external-apis/prices"));
		expect(listed.body.data.prices).toEqual([]);
		const list = await call(List.GET, req("GET", "/api/telemetry/external-apis"));
		expect(list.body.data.hosts[0].cost).toBeNull();
		expect((await call(Prices.DELETE, req("DELETE", "/api/telemetry/external-apis/prices?host=api.stripe.com"))).status).toBe(404);
		expect(db.externalApiPrice.rows).toHaveLength(1);
		// A data source of another organisation is refused outright.
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(Prices.GET, req("GET", "/api/telemetry/external-apis/prices"))).status).toBe(403);
		expect((await call(List.GET, req("GET", "/api/telemetry/external-apis"))).status).toBe(403);
	});
});
