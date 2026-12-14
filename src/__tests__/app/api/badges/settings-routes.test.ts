import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: "Secured by Shield360" badge — the settings routes. Reading needs
 * Data protection, changing needs the permission to manage policies; both act
 * on the caller's current environment only (another environment's badge is
 * "not found"); malformed JSON and input are 400; switching a badge off takes
 * it down at once; the scheduled evaluation is cron-only.
 */
import { createBadgeDb } from "../../../../../test-support/app-badges";

const fake = createBadgeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => {
	const actual = jest.requireActual("@/lib/rbac/permissions");
	return { ...actual, currentPrincipal: jest.fn() };
});
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn() }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
jest.mock("@/lib/security/badges/evaluate", () => ({
	evaluateBadge: jest.fn(async (id: string) => {
		const row = fake.badges.find((b) => b.id === id);
		if (row) Object.assign(row, { status: "verified", evaluatedAt: new Date(), results: [] });
		return { status: "verified" };
	}),
	runBadgeEvaluation: jest.fn(async () => ({ ran: true, evaluated: 0 })),
}));

import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { evaluateBadge, runBadgeEvaluation } from "@/lib/security/badges/evaluate";
import * as Collection from "@/app/api/app-badges/route";
import * as One from "@/app/api/app-badges/[id]/route";
import * as Evaluate from "@/app/api/app-badges/[id]/evaluate/route";
import * as Rotate from "@/app/api/app-badges/[id]/rotate/route";
import * as Cron from "@/app/api/app-badges/cron/route";

const grants = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (role: string | null, tenant = "tenant-a") => {
	(currentPrincipal as jest.Mock).mockResolvedValue(role ? { userId: "u1", organisationId: "org1", roleKey: role, permissions: grants(role) } : null);
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, tenant]);
};
const req = (method: string, path: string, body?: string) =>
	new Request(`http://localhost${path}`, { method, ...(body !== undefined ? { body, headers: { "Content-Type": "application/json" } } : {}) });
const ctx = (id: string) => ({ params: { id } });

async function create(body: Record<string, unknown> = {}) {
	const res = await Collection.POST(req("POST", "/api/app-badges", JSON.stringify({ app: "checkout-api", ...body })));
	return { res, data: (await res.json()).data };
}

beforeEach(() => {
	jest.clearAllMocks();
	fake.reset();
	fake.addConfig({ id: "tenant-a", projectId: "p1", organisationId: "org1", organisationName: "Acme" });
	fake.addConfig({ id: "tenant-b", projectId: "p2", organisationId: "org1", organisationName: "Acme" });
	fake.addConfig({ id: "tenant-x", projectId: "p9", organisationId: "org2", organisationName: "Other" });
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
	process.env.NEXTAUTH_URL = "https://app.shield360.ai";
});

it("needs a session, Data protection to read and policy management to change", async () => {
	as(null);
	expect((await Collection.GET(req("GET", "/api/app-badges?app=checkout-api"))).status).toBe(401);
	as("member");
	expect((await Collection.GET(req("GET", "/api/app-badges?app=checkout-api"))).status).toBe(403);
	as("security");
	expect((await Collection.GET(req("GET", "/api/app-badges?app=checkout-api"))).status).toBe(200);
	expect((await create()).res.status).toBe(201);
	as("viewer");
	expect((await create()).res.status).toBe(403);
});

it("refuses malformed JSON and input", async () => {
	as("admin");
	expect((await Collection.POST(req("POST", "/api/app-badges", "{nope"))).status).toBe(400);
	expect((await Collection.POST(req("POST", "/api/app-badges", JSON.stringify({ app: "bad'name" })))).status).toBe(400);
	expect((await create({ checks: [] })).res.status).toBe(400);
	expect((await create({ allowedDomains: ["not a host"] })).res.status).toBe(400);
	expect((await create({ displayName: "<b>x</b>" })).res.status).toBe(400);
	expect(fake.badges).toHaveLength(0);
	const { data } = await create();
	expect((await One.PUT(req("PUT", `/api/app-badges/${data.id}`, "[["), routeContext(ctx(data.id)))).status).toBe(400);
	expect((await One.PUT(req("PUT", `/api/app-badges/${data.id}`, JSON.stringify({ enabled: "on" })), routeContext(ctx(data.id)))).status).toBe(400);
	expect((await Collection.GET(req("GET", "/api/app-badges"))).status).toBe(400);
});

it("creates the badge off with every check and a random public id", async () => {
	as("admin");
	const { res, data } = await create();
	expect(res.status).toBe(201);
	expect(data).toMatchObject({ app: "checkout-api", enabled: false, checks: ["reporting", "guard", "injection", "plan"], status: "pending", baseUrl: "https://app.shield360.ai" });
	expect(data.publicId).toMatch(/^[A-Za-z0-9_-]{24}$/);
	expect(data.publicId).not.toBe(data.id);
	expect(evaluateBadge).not.toHaveBeenCalled();
	// Asking again returns the same badge.
	const again = await create({ enabled: true });
	expect(again.res.status).toBe(200);
	expect(again.data.id).toBe(data.id);
	expect(fake.badges[0].databaseConfigId).toBe("tenant-a");
	expect(fake.badges[0].createdByUserId).toBe("u1");
});

it("keeps to the caller's environment, whatever the request names", async () => {
	as("admin");
	const { data } = await create({ databaseConfigId: "tenant-b" });
	expect(fake.badges[0].databaseConfigId).toBe("tenant-a");
	as("admin", "tenant-b");
	expect((await (await Collection.GET(req("GET", "/api/app-badges?app=checkout-api"))).json()).data).toBeNull();
	expect((await One.PUT(req("PUT", `/api/app-badges/${data.id}`, JSON.stringify({ enabled: true })), routeContext(ctx(data.id)))).status).toBe(404);
	expect((await One.DELETE(req("DELETE", `/api/app-badges/${data.id}`), routeContext(ctx(data.id)))).status).toBe(404);
	expect((await Evaluate.POST(req("POST", `/api/app-badges/${data.id}/evaluate`), routeContext(ctx(data.id)))).status).toBe(404);
	expect((await Rotate.POST(req("POST", `/api/app-badges/${data.id}/rotate`), routeContext(ctx(data.id)))).status).toBe(404);
	expect(fake.badges[0].enabled).toBe(false);
	// An environment of another organisation is refused outright.
	as("admin", "tenant-x");
	expect((await Collection.GET(req("GET", "/api/app-badges?app=checkout-api"))).status).toBe(403);
});

it("evaluates on switching on, and takes the badge down at once on switching off", async () => {
	as("admin");
	const { data } = await create();
	const on = await One.PUT(req("PUT", `/api/app-badges/${data.id}`, JSON.stringify({ enabled: true, allowedDomains: ["acme.com"] })), routeContext(ctx(data.id)));
	expect(on.status).toBe(200);
	expect(evaluateBadge).toHaveBeenCalledWith(data.id);
	expect((await on.json()).data).toMatchObject({ enabled: true, status: "verified", verifiesNow: true, allowedDomains: ["acme.com"] });
	const off = await One.PUT(req("PUT", `/api/app-badges/${data.id}`, JSON.stringify({ enabled: false })), routeContext(ctx(data.id)));
	expect((await off.json()).data).toMatchObject({ enabled: false, status: "pending", verifiesNow: false });
	expect(fake.badges[0].evaluatedAt).toBeNull();
});

it("gives a new public id on rotation, and deletes", async () => {
	as("admin");
	const { data } = await create();
	const rotated = (await (await Rotate.POST(req("POST", `/api/app-badges/${data.id}/rotate`), routeContext(ctx(data.id)))).json()).data;
	expect(rotated.publicId).not.toBe(data.publicId);
	expect((await One.DELETE(req("DELETE", `/api/app-badges/${data.id}`), routeContext(ctx(data.id)))).status).toBe(200);
	expect(fake.badges).toHaveLength(0);
});

it("limits on-demand evaluation", async () => {
	as("admin");
	const { data } = await create();
	mockConsume.mockResolvedValue({ allowed: false, resetMs: 30_000 });
	expect((await Evaluate.POST(req("POST", `/api/app-badges/${data.id}/evaluate`), routeContext(ctx(data.id)))).status).toBe(429);
	expect(evaluateBadge).not.toHaveBeenCalled();
});

it("runs the scheduled evaluation for the cron only", async () => {
	const res = await Cron.POST(req("POST", "/api/app-badges/cron"));
	expect(res.status).toBe(401);
	expect(runBadgeEvaluation).not.toHaveBeenCalled();
});
