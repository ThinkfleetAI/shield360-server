/**
 * @jest-environment node
 *
 * SHIELD: budget enforcement routes. The decision answers only a valid
 * collector token and only from that token's own environment; it applies the
 * budget's rules to the freshest estimate; a source that cannot be read is
 * left out (the route answers 503 only when the decision itself fails, and the
 * device's fail mode decides). Budgets take and validate an enforcement
 * block. Overrides: anyone who reads budgets may ask; only a budget manager
 * may decide, never on their own request, and only once; every request is
 * held to the caller's organisation, project and environment; malformed JSON
 * is a 400; decisions are audited and lift the budget at once.
 */
const { createBudgetsDb } = require("../../../fixtures/budgets-db");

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
jest.mock("@/lib/platform/collector/enrollment", () => ({
	COLLECTOR_TOKEN_HEADER: "x-shield360-collector-token",
	authenticateCollector: jest.fn(),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/budgets/evaluate", () => ({
	runBudgetEvaluation: jest.fn(async () => ({ considered: 0, evaluated: 0, failed: 0, skipped: 0, alerts: 0 })),
}));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/identity/read", () => ({ departmentsByUser: jest.fn(async () => new Map([["bo@example.com", "Platform"]])) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Decision from "@/app/api/budgets/decision/route";
import * as Budgets from "@/app/api/budgets/route";
import * as Overrides from "@/app/api/budgets/overrides/route";
import * as Override from "@/app/api/budgets/overrides/[id]/route";
import * as Context from "@/app/api/budgets/overrides/context/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { authenticateCollector } from "@/lib/platform/collector/enrollment";
import { writeAuditEvent } from "@/lib/audit/record";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { forgetLimits } from "@/lib/budgets/enforcement/limits";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
let db: any;

function as(userId: string, permissions: string[]) {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
}

function req(method: string, path: string, body?: unknown, raw?: string, headers: Record<string, string> = {}) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
		json: async () => JSON.parse(text),
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

const snapshot = (spent: number) => ({
	periodKey: "2026-10",
	periodStart: "2026-10-01T00:00:00.000Z",
	periodEnd: "2099-11-01T00:00:00.000Z",
	timeZone: "UTC",
	spent,
	amount: 1000,
	percent: spent / 10,
	forecast: { point: spent, low: spent, high: spent, daily: [], method: { kind: "run_rate", historyDays: 14, dailyRate: 0, weekendFactor: null, recentRate: 0, windowRate: 0, trendPerDay: null, remainingDays: 1, seatsRemaining: 0, history: "own" } },
	approximate: false,
	measuredAt: new Date().toISOString(),
});

const ENFORCING = { rules: [{ atPercent: 80, action: "warn" }, { atPercent: 100, action: "block" }], gracePercent: 0, overridable: true, failClosed: true };

beforeEach(() => {
	jest.clearAllMocks();
	forgetLimits();
	db = mockHolder.db = createBudgetsDb();
	db.organisation.rows.push({ id: "org_a", timezone: "UTC" });
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" }, { id: "proj_b", organisationId: "org_b", name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a_staging", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	db.user.rows.push({ id: "user_admin", email: "admin@a.example", name: "Admin" }, { id: "user_other", email: "other@a.example", name: "Other" }, { id: "user_bo", email: "bo@example.com", name: "Bo" });
	db.organisationUser.rows.push({ id: "m1", organisationId: "org_a", userId: "user_admin" }, { id: "m2", organisationId: "org_a", userId: "user_bo" });
	db.budget.rows.push(
		{ id: "bud_a", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", name: "Project A", scopeType: "project", period: "monthly", amountUsd: 1000, basis: "charged", thresholds: [50, 80, 100], enabled: true, status: "over", snapshot: snapshot(1000), enforcement: ENFORCING, ownerUserId: "user_admin", createdAt: new Date(), updatedAt: new Date() },
		{ id: "bud_alert", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", name: "Alert only", scopeType: "project", period: "monthly", amountUsd: 1000, basis: "charged", thresholds: [100], enabled: true, status: "over", snapshot: snapshot(2000), enforcement: {}, ownerUserId: null, createdAt: new Date(), updatedAt: new Date() },
		{ id: "bud_b", organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", name: "Other org", scopeType: "project", period: "monthly", amountUsd: 1, basis: "charged", thresholds: [100], enabled: true, status: "over", snapshot: snapshot(5000), enforcement: ENFORCING, ownerUserId: null, createdAt: new Date(), updatedAt: new Date() }
	);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(authenticateCollector).mockImplementation(async (token: string) => (token === "s360c_device_a" ? { id: "dev_a", databaseConfigId: "cfg_a", hostname: "h", kind: "proxy" } : null));
	as("user_admin", ["budgets.read", "budgets.manage"]);
});

const device = (query: string, token = "s360c_device_a", origin?: string) =>
	req("GET", `/api/budgets/decision?${query}`, undefined, undefined, { "x-shield360-collector-token": token, ...(origin ? { origin } : {}) });

describe("GET /api/budgets/decision", () => {
	it("refuses a missing or unknown collector token", async () => {
		expect((await call(Decision.GET, req("GET", "/api/budgets/decision"))).status).toBe(401);
		expect((await call(Decision.GET, device("person=bo", "s360c_wrong"))).status).toBe(401);
	});

	it("decides from the token's own environment only, with who to ask and how", async () => {
		const { status, body } = await call(Decision.GET, device("person=bo%40example.com&tool=openai&model=gpt-4o&cost=0.02"));
		expect(status).toBe(200);
		expect(body).toEqual(expect.objectContaining({ action: "block", code: "budget_block", failClosed: true }));
		expect(body.limit.id).toBe("bud_a");
		expect(body.contact).toEqual({ name: "Admin", email: "admin@a.example" });
		expect(body.overrideUrl).toMatch(/\/costs\/budgets\/override\?budget=bud_a&person=bo%40example\.com$/);
		expect(body.figure.basis).toBe("estimate");
		expect(body.ttlSeconds).toBe(60);
		// The other organisation's budget, at 5000×, is never weighed.
		expect(JSON.stringify(body)).not.toMatch(/Other org/);
	});

	it("an alert-only budget never blocks", async () => {
		db.budget.rows.splice(0, 1);
		forgetLimits();
		expect((await call(Decision.GET, device("person=bo"))).body.action).toBe("allow");
	});

	it("leaves out a source of limits that cannot be read rather than failing the decision", async () => {
		db.budget.findMany = async () => {
			throw new Error("db down");
		};
		const { status, body } = await call(Decision.GET, device("person=bo"));
		expect(status).toBe(200);
		expect(body.action).toBe("allow");
	});

	it("answers the browser extension's preflight", async () => {
		const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
		const pre = Decision.OPTIONS(req("OPTIONS", "/api/budgets/decision", undefined, undefined, { origin }));
		expect(pre.status).toBe(204);
	});
});

describe("budgets take an enforcement block", () => {
	it("stores valid rules and refuses invalid ones", async () => {
		const created = await call(
			Budgets.POST,
			req("POST", "/api/budgets", { name: "B", scopeType: "project", amountUsd: 10, enforcement: { rules: [{ atPercent: 90, action: "throttle", requestsPerMinute: 3 }], gracePercent: 5 } })
		);
		expect(created.status).toBe(201);
		expect(created.body.data.enforcement).toEqual({ rules: [{ atPercent: 90, action: "throttle", requestsPerMinute: 3 }], gracePercent: 5, overridable: true, failClosed: false });
		for (const enforcement of [
			{ rules: [{ atPercent: 90, action: "throttle" }] },
			{ rules: [{ atPercent: 0, action: "warn" }] },
			{ rules: [{ atPercent: 90, action: "explode" }] },
			{ rules: [], gracePercent: 101 },
			"block",
		]) {
			const refused = await call(Budgets.POST, req("POST", "/api/budgets", { name: "B", scopeType: "project", amountUsd: 10, enforcement }));
			expect(refused.status).toBe(400);
		}
	});
});

describe("overrides", () => {
	const ask = (body: unknown) => call(Overrides.POST, req("POST", "/api/budgets/overrides", body));

	it("refuses malformed JSON and bad requests", async () => {
		expect((await call(Overrides.POST, req("POST", "/api/budgets/overrides", undefined, "{not json"))).status).toBe(400);
		expect((await call(Override.PATCH, req("PATCH", "/api/budgets/overrides/x", undefined, "{"), { id: "x" })).status).toBe(400);
		expect((await ask({ budgetId: "bud_a", reason: "x", minutes: 60 })).status).toBe(400);
		expect((await ask({ budgetId: "bud_a", reason: "Release day", minutes: 5 })).status).toBe(400);
		expect((await ask({ budgetId: "bud_alert", reason: "Release day", minutes: 60 })).status).toBe(400);
	});

	it("never reaches a budget in another environment or organization", async () => {
		expect((await ask({ budgetId: "bud_b", reason: "Release day", minutes: 60 })).status).toBe(404);
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a_staging"]);
		expect((await ask({ budgetId: "bud_a", reason: "Release day", minutes: 60 })).status).toBe(404);
		expect((await call(Context.GET, req("GET", "/api/budgets/overrides/context?budget=bud_a"))).status).toBe(404);
	});

	it("anyone who reads budgets may ask; approvers are alerted; asking twice returns the same request", async () => {
		as("user_bo", ["budgets.read"]);
		const first = await ask({ budgetId: "bud_a", reason: "Release day", minutes: 240, person: "bo@example.com" });
		expect(first.status).toBe(201);
		expect(first.body.data).toEqual(expect.objectContaining({ status: "pending", subjectPerson: "bo@example.com", requestedByMe: true }));
		expect(mocked(emitAlertEvent)).toHaveBeenCalledWith(expect.objectContaining({ kind: "budget.override_requested", databaseConfigId: "cfg_a" }));
		const again = await ask({ budgetId: "bud_a", reason: "Still release day", minutes: 60 });
		expect(again.body.data.id).toBe(first.body.data.id);
		expect(db.budgetOverride.rows).toHaveLength(1);
		const ctx = await call(Context.GET, req("GET", "/api/budgets/overrides/context?budget=bud_a"));
		expect(ctx.body.data.pending.id).toBe(first.body.data.id);
		expect(ctx.body.data.budget).toEqual(expect.objectContaining({ ownerEmail: "admin@a.example", overridable: true }));
	});

	it("only a manager decides, never their own request, and only once; an approval lifts the budget at once", async () => {
		as("user_bo", ["budgets.read"]);
		const id = (await ask({ budgetId: "bud_a", reason: "Release day", minutes: 60, person: "bo@example.com" })).body.data.id;
		// The requester cannot approve, even with budgets.manage.
		expect((await call(Override.PATCH, req("PATCH", `/api/budgets/overrides/${id}`, { decision: "approve" }), { id })).status).toBe(403);
		as("user_bo", ["budgets.read", "budgets.manage"]);
		expect((await call(Override.PATCH, req("PATCH", `/api/budgets/overrides/${id}`, { decision: "approve" }), { id })).status).toBe(403);

		const blocked = await call(Decision.GET, device("person=bo%40example.com"));
		expect(blocked.body.action).toBe("block");

		as("user_admin", ["budgets.read", "budgets.manage"]);
		const approved = await call(Override.PATCH, req("PATCH", `/api/budgets/overrides/${id}`, { decision: "approve", minutes: 120, note: "OK for today" }), { id });
		expect(approved.status).toBe(200);
		expect(approved.body.data).toEqual(expect.objectContaining({ status: "approved", active: true, decidedByEmail: "admin@a.example" }));
		expect(new Date(approved.body.data.expiresAt).getTime() - new Date(approved.body.data.startsAt).getTime()).toBe(120 * 60_000);
		expect((await call(Override.PATCH, req("PATCH", `/api/budgets/overrides/${id}`, { decision: "deny" }), { id })).status).toBe(409);

		const lifted = await call(Decision.GET, device("person=bo%40example.com"));
		expect(lifted.body).toEqual(expect.objectContaining({ action: "allow", code: "budget_override" }));
		// Only for the person it was asked for.
		expect((await call(Decision.GET, device("person=cy%40example.com"))).body.action).toBe("block");

		const actions = mocked(writeAuditEvent).mock.calls.map((c) => c[0].action);
		expect(actions).toEqual(expect.arrayContaining(["budget.override.approved"]));

		const revoked = await call(Override.PATCH, req("PATCH", `/api/budgets/overrides/${id}`, { decision: "revoke" }), { id });
		expect(revoked.body.data.active).toBe(false);
		expect((await call(Decision.GET, device("person=bo%40example.com"))).body.action).toBe("block");
	});

	it("a member without budgets.manage sees only their own requests and cannot decide", async () => {
		as("user_bo", ["budgets.read"]);
		await ask({ budgetId: "bud_a", reason: "Release day", minutes: 60 });
		as("user_admin", ["budgets.read"]);
		const list = await call(Overrides.GET, req("GET", "/api/budgets/overrides"));
		expect(list.body.data).toEqual({ canApprove: false, overrides: [] });
		const id = db.budgetOverride.rows[0].id;
		expect((await call(Override.PATCH, req("PATCH", `/api/budgets/overrides/${id}`, { decision: "approve" }), { id })).status).toBe(403);
	});

	it("a requester may withdraw a pending request", async () => {
		as("user_bo", ["budgets.read"]);
		const id = (await ask({ budgetId: "bud_a", reason: "Release day", minutes: 60 })).body.data.id;
		const done = await call(Override.PATCH, req("PATCH", `/api/budgets/overrides/${id}`, { decision: "cancel" }), { id });
		expect(done.body.data.status).toBe("cancelled");
	});
});
