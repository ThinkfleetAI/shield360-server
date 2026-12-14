/**
 * @jest-environment node
 *
 * SHIELD: cost per app — the SDK's budget check. GET /api/budgets/decision
 * answers an environment API key (verified like every SDK route) for the
 * app it names, from the key's own environment only. The subject is the app
 * and model alone: a key cannot ask about a person, a tool or a vendor key.
 * Project budgets apply to the app as to everything else; a session, a
 * missing app or a missing credential is refused. Collector tokens are
 * unchanged (enforcement.test.ts).
 */
const { createBudgetsDb } = require("../../../fixtures/budgets-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	COLLECTOR_TOKEN_HEADER: "x-shield360-collector-token",
	authenticateCollector: jest.fn(async () => null),
}));
jest.mock("@/lib/platform/identity/read", () => ({ departmentsByUser: jest.fn(async () => new Map()) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Decision from "@/app/api/budgets/decision/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { forgetLimits } from "@/lib/budgets/enforcement/limits";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN } from "@/constants/route";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
let db: any;

function req(path: string, headers: Record<string, string> = {}) {
	const request = {
		method: "GET",
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
	};
	return request as unknown as Request;
}

const sdk = (query: string) => req(`/api/budgets/decision?${query}`, { authorization: "Bearer s360_test_key" });

async function call(request: Request) {
	const response = await (Decision.GET as any)(request, { params: {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

const snapshot = (spent: number) => ({
	periodKey: "2026-10",
	periodStart: "2026-10-01T00:00:00.000Z",
	periodEnd: "2099-11-01T00:00:00.000Z",
	timeZone: "UTC",
	spent,
	amount: 100,
	percent: spent,
	forecast: { point: spent, low: spent, high: spent, daily: [], method: { kind: "run_rate", historyDays: 14, dailyRate: 0, weekendFactor: null, recentRate: 0, windowRate: 0, trendPerDay: null, remainingDays: 1, seatsRemaining: 0, history: "own" } },
	approximate: false,
	measuredAt: new Date().toISOString(),
});
const BLOCK = { rules: [{ atPercent: 80, action: "warn" }, { atPercent: 100, action: "block" }], gracePercent: 0, overridable: false, failClosed: true };

function budget(fields: Record<string, unknown>) {
	db.budget.rows.push({
		id: `bud_${db.budget.rows.length + 1}`,
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Budget",
		scopeType: "app",
		scopeValue: "checkout-api",
		period: "monthly",
		amountUsd: 100,
		basis: "charged",
		thresholds: [100],
		enabled: true,
		status: "over",
		snapshot: snapshot(120),
		enforcement: BLOCK,
		ownerUserId: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		...fields,
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	forgetLimits();
	db = mockHolder.db = createBudgetsDb();
	mocked(resolveRequestAuth).mockResolvedValue([null, { databaseConfigId: "cfg_a", userId: "user_a", via: "apiKey" }]);
});

describe("the SDK's budget check", () => {
	it("is reachable with an API key: the middleware lets a Bearer key through to it", () => {
		expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).toContain("/api/budgets/decision");
		// Collector tokens still reach it with no session.
		expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toContain("/api/budgets/decision");
	});

	it("blocks an app over its budget, from the key's own environment", async () => {
		budget({ name: "Checkout" });
		budget({ name: "Other environment", databaseConfigId: "cfg_other", snapshot: snapshot(5000) });
		const { status, body } = await call(sdk("app=checkout-api&model=gpt-4o&cost=0.01"));
		expect(status).toBe(200);
		expect(body).toMatchObject({ action: "block", code: "budget_block", failClosed: true });
		expect(body.limit.name).toBe("Checkout");
		expect(body.limit.scope).toBe("App: checkout-api");
		expect(body.figure.basis).toBe("estimate");
	});

	it("does not apply one app's budget to another, and applies a project budget to every app", async () => {
		budget({ name: "Checkout" });
		expect((await call(sdk("app=search-api"))).body.action).toBe("allow");
		budget({ name: "Project", scopeType: "project", scopeValue: null, snapshot: snapshot(85) });
		forgetLimits();
		const { body } = await call(sdk("app=search-api"));
		expect(body).toMatchObject({ action: "warn", code: "budget_warn" });
		expect(body.limit.name).toBe("Project");
	});

	it("answers for the app and model only: a person or tool named by an API key is ignored", async () => {
		budget({ name: "Ana", scopeType: "person", scopeValue: "ana@example.com" });
		budget({ name: "Cursor", scopeType: "tool", scopeValue: "cursor" });
		const { body } = await call(sdk("app=checkout-other&person=ana%40example.com&tool=cursor"));
		expect(body.action).toBe("allow");
	});

	it("gives headroom the SDK can cache against", async () => {
		budget({ name: "Checkout", snapshot: snapshot(50) });
		const { body } = await call(sdk("app=checkout-api"));
		expect(body.action).toBe("allow");
		// The warn rule at 80% of $100, less what is spent, taken a little early.
		expect(body.headroomUsd).toBeCloseTo(29.95, 2);
		expect(body.ttlSeconds).toBe(60);
	});

	it("refuses a request with no app, no credential, or a session instead of a key", async () => {
		expect((await call(sdk("model=gpt-4o"))).status).toBe(400);
		expect((await call(sdk(`app=${"a".repeat(300)}`))).status).toBe(400);
		expect((await call(req("/api/budgets/decision?app=checkout-api"))).status).toBe(401);
		mocked(resolveRequestAuth).mockResolvedValue([null, { databaseConfigId: undefined, userId: "user_a", via: "session" }]);
		expect((await call(sdk("app=checkout-api"))).status).toBe(401);
		mocked(resolveRequestAuth).mockResolvedValue(["Unauthorized", null]);
		expect((await call(sdk("app=checkout-api"))).status).toBe(401);
	});
});
