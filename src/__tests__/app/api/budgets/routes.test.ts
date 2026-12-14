/**
 * @jest-environment node
 *
 * The Budgets API: who may read and change what, that every read and write is
 * held to the caller's organisation, project and environment, that malformed
 * bodies and ids are refused with 400 or 404, that changes reach the audit
 * log, and that the job answers only the cron.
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
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/budgets/evaluate", () => ({
	runBudgetEvaluation: jest.fn(async () => ({ considered: 1, evaluated: 1, failed: 0, skipped: 0, alerts: 0 })),
}));
jest.mock("@/lib/platform/identity/read", () => ({ departmentsByUser: jest.fn(async () => new Map([["ana", "Engineering"]])) }));
jest.mock("@/lib/platform/collector/spend-report", () => ({ NOT_IN_DIRECTORY: "Not in the directory" }));
jest.mock("@/lib/platform/spend/attribution", () => ({
	attributeKeySpend: jest.fn(async () => ({ keys: [{ keyId: "key_1", name: "CI", token: "[key_hint:fp_0123abcd]", product: "Anthropic API", amount: 10 }] })),
}));
jest.mock("@/lib/budgets/measure", () => {
	const actual = jest.requireActual("@/lib/budgets/measure");
	const breakdown = (keys: string[]) => ({ rows: keys.map((key) => ({ key, chargedCost: 1, seatCost: 0, withSubscriptions: 1 })), distinct: keys.length });
	const fake = {
		report: jest.fn(async () => ({
			totals: { chargedCost: 100, withSubscriptions: 130, seatCost: 30 },
			overTime: [],
			byTool: breakdown(["Claude Code", "Cursor"]),
			byModel: breakdown(["claude-sonnet-4"]),
			byDepartment: breakdown(["Engineering", "Not in the directory"]),
			options: { people: ["ana", "bo"], machines: [] },
		})),
		keySpend: jest.fn(async () => []),
	};
	return { ...actual, liveSpendSources: fake };
});
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Budgets from "@/app/api/budgets/route";
import * as Budget from "@/app/api/budgets/[id]/route";
import * as Options from "@/app/api/budgets/options/route";
import * as Forecast from "@/app/api/budgets/forecast/route";
import * as Settings from "@/app/api/budgets/settings/route";
import * as Evaluate from "@/app/api/budgets/evaluate/route";
import * as Cron from "@/app/api/budgets/cron/route";
import * as VendorLimits from "@/app/api/budgets/vendor-limits/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { runBudgetEvaluation } from "@/lib/budgets/evaluate";
import { departmentsByUser } from "@/lib/platform/identity/read";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { CRON_JOB_ROUTES } from "@/constants/route";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

let db: any;

function as(permissions: string[], organisationId: string | null = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: "user_admin",
		organisationId: organisationId ?? undefined,
		roleKey: "custom",
		permissions: new Set(permissions),
	});
}

const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;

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

const VALID = { name: "Engineering AI", scopeType: "project", period: "monthly", amountUsd: 5000, basis: "charged" };

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createBudgetsDb();
	db.organisation.rows.push({ id: "org_a", timezone: "Europe/London" }, { id: "org_b", timezone: null });
	db.project.rows.push(
		{ id: "proj_a", organisationId: "org_a", name: "A" },
		{ id: "proj_a2", organisationId: "org_a", name: "A2" },
		{ id: "proj_b", organisationId: "org_b", name: "B" }
	);
	db.databaseConfig.rows.push(
		{ id: "cfg_a", projectId: "proj_a" },
		{ id: "cfg_a_staging", projectId: "proj_a" },
		{ id: "cfg_a2", projectId: "proj_a2" },
		{ id: "cfg_b", projectId: "proj_b" }
	);
	db.user.rows.push({ id: "user_admin", email: "admin@a.example", name: "Admin" }, { id: "user_b", email: "b@b.example", name: "B" });
	db.organisationUser.rows.push({ id: "m1", organisationId: "org_a", userId: "user_admin" }, { id: "m2", organisationId: "org_b", userId: "user_b" });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("permissions", () => {
	it("refuses callers who are not signed in or have no organization", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await call(Budgets.GET, req("GET", "/api/budgets"))).status).toBe(401);
		as(["budgets.read"], null);
		expect((await call(Budgets.GET, req("GET", "/api/budgets"))).status).toBe(403);
	});

	it("refuses a role without budgets.read everything, and says which permission", async () => {
		as(["costs.read", "metrics.read"]);
		for (const [handler, request] of [
			[Budgets.GET, req("GET", "/api/budgets")],
			[Forecast.GET, req("GET", "/api/budgets/forecast")],
		] as const) {
			const { status, body } = await call(handler, request);
			expect(status).toBe(403);
			expect(body.err).toMatch(/view budgets/);
		}
	});

	it("lets budgets.read read but not change anything", async () => {
		as(["budgets.read"]);
		const list = await call(Budgets.GET, req("GET", "/api/budgets"));
		expect(list.status).toBe(200);
		expect(list.body.data.canManage).toBe(false);
		expect((await call(Forecast.GET, req("GET", "/api/budgets/forecast"))).status).toBe(200);
		const refused = [
			await call(Budgets.POST, req("POST", "/api/budgets", VALID)),
			await call(Budget.PATCH, req("PATCH", "/api/budgets/x", { name: "B" }), { id: "x" }),
			await call(Budget.DELETE, req("DELETE", "/api/budgets/x"), { id: "x" }),
			await call(Options.GET, req("GET", "/api/budgets/options")),
			await call(Settings.PATCH, req("PATCH", "/api/budgets/settings", { timeZone: "UTC" })),
			await call(Evaluate.POST, req("POST", "/api/budgets/evaluate")),
		];
		for (const r of refused) {
			expect(r.status).toBe(403);
			expect(r.body.err).toMatch(/manage budgets/);
		}
		expect(db.budget.rows).toHaveLength(0);
	});

	it("budgets.manage creates, changes and removes, and each change is audited", async () => {
		as(["budgets.read", "budgets.manage"]);
		const created = await call(Budgets.POST, req("POST", "/api/budgets", VALID));
		expect(created.status).toBe(201);
		const id = created.body.data.id;
		expect(created.body.data).toEqual(expect.objectContaining({ name: "Engineering AI", thresholds: [50, 80, 100], status: "no_data", snapshot: null }));
		expect((await call(Budget.PATCH, req("PATCH", `/api/budgets/${id}`, { amountUsd: 6000 }), { id })).body.data.amountUsd).toBe(6000);
		expect((await call(Budget.DELETE, req("DELETE", `/api/budgets/${id}`), { id })).status).toBe(200);
		expect(db.budget.rows).toHaveLength(0);
		const actions = mocked(writeAuditEvent).mock.calls.map((c) => c[0].action);
		expect(actions).toEqual(expect.arrayContaining(["budgets.create", "budgets.update", "budgets.delete"]));
	});

	it("the shipped roles: everyone who reads costs reads budgets; only administrators manage them", () => {
		for (const key of ["compliance", "analyst", "member", "viewer"]) {
			expect([key, role(key).includes("budgets.read"), role(key).includes("budgets.manage")]).toEqual([key, true, false]);
		}
		expect(role("admin")).toEqual(expect.arrayContaining(["budgets.read", "budgets.manage"]));
	});

	it("the migration writes the same grants into the stored system roles", () => {
		const { readFileSync } = require("fs");
		const { join } = require("path");
		const sql = readFileSync(join(__dirname, "../../../../../prisma/migrations/20260928170000_budgets/migration.sql"), "utf8");
		expect(sql).toMatch(/array_append\("permissions", 'budgets\.read'\)[\s\S]*'admin', 'compliance', 'analyst', 'member', 'viewer'/);
		expect(sql).toMatch(/array_append\("permissions", 'budgets\.manage'\)[\s\S]*"key" = 'admin'/);
	});
});

describe("malformed input is a 400", () => {
	beforeEach(() => as(["budgets.read", "budgets.manage"]));

	it("refuses bodies that are not JSON", async () => {
		for (const [handler, request, params] of [
			[Budgets.POST, req("POST", "/api/budgets", undefined, "{not json"), undefined],
			[Budget.PATCH, req("PATCH", "/api/budgets/x", undefined, "nope"), { id: "x" }],
			[Settings.PATCH, req("PATCH", "/api/budgets/settings", undefined, "}"), undefined],
		] as const) {
			const { status, body } = await call(handler, request, params as any);
			expect(status).toBe(400);
			expect(body.err).toBe("The request body is not valid JSON.");
		}
	});

	it.each([
		["an array", []],
		["a string", "budget"],
		["no name", { ...VALID, name: "  " }],
		["a name too long", { ...VALID, name: "x".repeat(121) }],
		["a control character in the name", { ...VALID, name: "a\u0000b" }],
		["an unknown scope", { ...VALID, scopeType: "department" }],
		["a person scope with no person", { ...VALID, scopeType: "person" }],
		// SHIELD: cost per app.
		["an app scope with no app", { ...VALID, scopeType: "app" }],
		["an app name too long", { ...VALID, scopeType: "app", scopeValue: "a".repeat(257) }],
		["a control character in the app name", { ...VALID, scopeType: "app", scopeValue: "checkout\u0007" }],
		["an unknown period", { ...VALID, period: "weekly" }],
		["a zero amount", { ...VALID, amountUsd: 0 }],
		["a negative amount", { ...VALID, amountUsd: -5 }],
		["an amount as a string", { ...VALID, amountUsd: "5000" }],
		["an infinite amount", { ...VALID, amountUsd: 1e400 }],
		["an unknown basis", { ...VALID, basis: "gross" }],
		["empty thresholds", { ...VALID, thresholds: [] }],
		["fractional thresholds", { ...VALID, thresholds: [50.5] }],
		["too many thresholds", { ...VALID, thresholds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }],
		["a malformed owner id", { ...VALID, ownerUserId: "../../etc" }],
		["an owner from another organization", { ...VALID, ownerUserId: "user_b" }],
		["enabled as a string", { ...VALID, enabled: "yes" }],
	])("refuses %s", async (_label, body) => {
		const { status, body: response } = await call(Budgets.POST, req("POST", "/api/budgets", body));
		expect(status).toBe(400);
		expect(typeof response.err).toBe("string");
		expect(db.budget.rows).toHaveLength(0);
	});

	it("refuses a team budget when no directory gives anyone a department", async () => {
		mocked(departmentsByUser).mockResolvedValueOnce(new Map());
		const { status, body } = await call(Budgets.POST, req("POST", "/api/budgets", { ...VALID, scopeType: "team", scopeValue: "Engineering" }));
		expect(status).toBe(400);
		expect(body.err).toMatch(/directory/);
	});

	it("accepts a team budget when the directory supplies departments", async () => {
		const { status, body } = await call(Budgets.POST, req("POST", "/api/budgets", { ...VALID, scopeType: "team", scopeValue: "Engineering" }));
		expect(status).toBe(201);
		expect(body.data).toEqual(expect.objectContaining({ scopeType: "team", scopeValue: "Engineering" }));
	});

	// SHIELD: cost per app.
	it("accepts an app budget on a service name", async () => {
		const { status, body } = await call(Budgets.POST, req("POST", "/api/budgets", { ...VALID, scopeType: "app", scopeValue: " checkout-api " }));
		expect(status).toBe(201);
		expect(body.data).toEqual(expect.objectContaining({ scopeType: "app", scopeValue: "checkout-api" }));
	});

	it("refuses an unknown time zone, and stores a known one on the organization", async () => {
		expect((await call(Settings.PATCH, req("PATCH", "/api/budgets/settings", { timeZone: "Mars/Olympus" }))).status).toBe(400);
		expect((await call(Settings.PATCH, req("PATCH", "/api/budgets/settings", { timeZone: "UTC'; DROP" }))).status).toBe(400);
		expect((await call(Settings.PATCH, req("PATCH", "/api/budgets/settings", ["UTC"]))).status).toBe(400);
		const ok = await call(Settings.PATCH, req("PATCH", "/api/budgets/settings", { timeZone: "America/Chicago" }));
		expect(ok.status).toBe(200);
		expect(db.organisation.rows.find((o: any) => o.id === "org_a").timezone).toBe("America/Chicago");
		expect(db.organisation.rows.find((o: any) => o.id === "org_b").timezone).toBeNull();
	});

	it("a malformed id is simply not found", async () => {
		const { status } = await call(Budget.PATCH, req("PATCH", "/api/budgets/..%2F", { name: "x" }), { id: "../x" });
		expect(status).toBe(404);
	});

	it("rounds the amount to cents and orders the thresholds", async () => {
		const { body } = await call(Budgets.POST, req("POST", "/api/budgets", { ...VALID, amountUsd: 1234.567, thresholds: [100, 50, 90, 50] }));
		expect(body.data.amountUsd).toBe(1234.57);
		expect(body.data.thresholds).toEqual([50, 90, 100]);
	});
});

describe("isolation", () => {
	beforeEach(() => as(["budgets.read", "budgets.manage"]));

	async function seed() {
		const mine = await db.budget.create({ data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", name: "Mine", scopeType: "project", period: "monthly", amountUsd: 1 } });
		const staging = await db.budget.create({ data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a_staging", name: "Staging", scopeType: "project", period: "monthly", amountUsd: 1 } });
		const sibling = await db.budget.create({ data: { organisationId: "org_a", projectId: "proj_a2", databaseConfigId: "cfg_a2", name: "Sibling", scopeType: "project", period: "monthly", amountUsd: 1 } });
		const foreign = await db.budget.create({ data: { organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", name: "Foreign", scopeType: "project", period: "monthly", amountUsd: 1 } });
		return { mine, staging, sibling, foreign };
	}

	it("lists only the caller's project and environment", async () => {
		await seed();
		const { body } = await call(Budgets.GET, req("GET", "/api/budgets"));
		expect(body.data.budgets.map((b: any) => b.name)).toEqual(["Mine"]);
		expect(body.data.timeZone).toBe("Europe/London");
	});

	it("cannot change or delete another organization's, project's or environment's budget: 404, nothing changed", async () => {
		const { staging, sibling, foreign } = await seed();
		for (const other of [staging, sibling, foreign]) {
			const patched = await call(Budget.PATCH, req("PATCH", `/api/budgets/${other.id}`, { name: "Hijacked" }), { id: other.id });
			expect(patched.status).toBe(404);
			const deleted = await call(Budget.DELETE, req("DELETE", `/api/budgets/${other.id}`), { id: other.id });
			expect(deleted.status).toBe(404);
		}
		expect(db.budget.rows.map((b: any) => b.name).sort()).toEqual(["Foreign", "Mine", "Sibling", "Staging"]);
	});

	it("never takes the organization, project or config from the body", async () => {
		const { body } = await call(Budgets.POST, req("POST", "/api/budgets", { ...VALID, organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b" }));
		const row = db.budget.rows.find((b: any) => b.id === body.data.id);
		expect([row.organisationId, row.projectId, row.databaseConfigId]).toEqual(["org_a", "proj_a", "cfg_a"]);
	});

	it("refuses a config in another organization's project", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		const { status } = await call(Budgets.GET, req("GET", "/api/budgets"));
		expect(status).toBe(403);
		expect((await call(Budgets.POST, req("POST", "/api/budgets", VALID))).status).toBe(403);
		expect(db.budget.rows).toHaveLength(0);
	});

	it("refuses when no project is resolved", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue(["Forbidden", null]);
		expect((await call(Budgets.GET, req("GET", "/api/budgets"))).status).toBe(403);
		mocked(resolveCollectorTenant).mockResolvedValue(["Unauthorized", null]);
		expect((await call(Budgets.GET, req("GET", "/api/budgets"))).status).toBe(401);
	});

	it("recalculating reads only the caller's project and environment", async () => {
		await seed();
		const { status } = await call(Evaluate.POST, req("POST", "/api/budgets/evaluate"));
		expect(status).toBe(200);
		expect(mocked(runBudgetEvaluation)).toHaveBeenCalledWith(expect.anything(), { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" });
	});

	it("offers owners only from the caller's organization, and teams without the not-in-directory row", async () => {
		const { status, body } = await call(Options.GET, req("GET", "/api/budgets/options"));
		expect(status).toBe(200);
		expect(body.data.owners.map((o: any) => o.email)).toEqual(["admin@a.example"]);
		expect(body.data.teams).toEqual(["Engineering"]);
		expect(body.data.tools).toEqual(["Claude Code", "Cursor"]);
		expect(body.data.people).toEqual(["ana", "bo"]);
		// SHIELD: a key is labelled by its name, never its hint.
		expect(body.data.apiKeys).toEqual([{ id: "key_1", label: "CI · Anthropic API" }]);
	});

	it("changing what a budget is on starts its alerts afresh", async () => {
		const { mine } = await seed();
		const row = db.budget.rows.find((b: any) => b.id === mine.id);
		Object.assign(row, { alertState: { period: "2026-09", fired: [50], forecast: true }, status: "at_risk", snapshot: { periodKey: "2026-09" } });
		await call(Budget.PATCH, req("PATCH", `/api/budgets/${mine.id}`, { name: "Renamed" }), { id: mine.id });
		expect(row.alertState.fired).toEqual([50]);
		await call(Budget.PATCH, req("PATCH", `/api/budgets/${mine.id}`, { scopeType: "tool", scopeValue: "Cursor" }), { id: mine.id });
		expect(row.alertState).toEqual({});
		expect(row.status).toBe("no_data");
	});
});

describe("the forecast and the job", () => {
	it("forecasts the caller's month in the organization's zone", async () => {
		as(["budgets.read"]);
		const { status, body } = await call(Forecast.GET, req("GET", "/api/budgets/forecast"));
		expect(status).toBe(200);
		expect(body.data.timeZone).toBe("Europe/London");
		expect(body.data.spent).toEqual({ charged: 100, total: 130 });
		expect(body.data.forecast.charged.method.kind).toBe("no_usage");
	});

	it("the job answers only the cron, and is registered as a cron-only route", async () => {
		const refused = await call(Cron.POST, req("POST", "/api/budgets/cron"));
		expect(refused.status).toBe(401);
		expect(mocked(runBudgetEvaluation)).not.toHaveBeenCalled();
		const ok = await call(Cron.POST, req("POST", "/api/budgets/cron", {}, undefined, { "x-cron-job": process.env.CRON_JOB_SECRET || "true" }));
		expect(ok.status).toBe(200);
		expect(mocked(runBudgetEvaluation)).toHaveBeenCalledTimes(1);
		expect(CRON_JOB_ROUTES).toContain("/api/budgets/cron");
	});
});

// SHIELD: vendor spend limits — read under budgets.read, held to the caller.
describe("limits set in vendors", () => {
	const row = (over: Record<string, unknown>) => ({
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		connectorId: "spend:claude",
		source: "claude_enterprise",
		scopeType: "user",
		scopeId: "user_jane",
		subject: "jane@acme.example",
		amount: 750,
		period: "monthly",
		origin: "user",
		spent: 600,
		currency: "USD",
		subjectName: null,
		originDetail: null,
		resetsAt: null,
		removedAt: null,
		firstSeenAt: new Date(),
		changedAt: new Date(),
		syncedAt: new Date(),
		...over,
	});

	it("needs budgets.read", async () => {
		as(["costs.read"]);
		const { status, body } = await call(VendorLimits.GET, req("GET", "/api/budgets/vendor-limits"));
		expect(status).toBe(403);
		expect(body.err).toMatch(/view budgets/);
	});

	it("lists only the caller's project and environment, with each limit's last change", async () => {
		as(["budgets.read"]);
		db.vendorSpendLimit.rows.push(
			row({ id: "vsl_a" }),
			row({ id: "vsl_staging", databaseConfigId: "cfg_a_staging", subject: "staging@acme.example" }),
			row({ id: "vsl_b", organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", subject: "other@b.example" }),
			row({ id: "vsl_removed", scopeId: "user_old", subject: "old@acme.example", removedAt: new Date() })
		);
		db.vendorSpendLimitChange.rows.push(
			{ id: "c1", limitId: "vsl_a", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", connectorId: "spend:claude", kind: "changed", amountBefore: 500, amountAfter: 750, detectedAt: new Date() },
			{ id: "c2", limitId: "vsl_b", organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", connectorId: "spend:claude", kind: "changed", amountBefore: 1, amountAfter: 2, detectedAt: new Date() }
		);
		const { status, body } = await call(VendorLimits.GET, req("GET", "/api/budgets/vendor-limits"));
		expect(status).toBe(200);
		expect(body.data.limits.map((l: any) => l.subject)).toEqual(["jane@acme.example"]);
		expect(body.data.limits[0]).toMatchObject({ amount: 750, percent: 80, lastChange: { kind: "changed", amountBefore: 500, amountAfter: 750 } });
		expect(body.data.changes.map((c: any) => c.id)).toEqual(["c1"]);
	});
});
