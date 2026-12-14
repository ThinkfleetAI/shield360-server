/**
 * @jest-environment node
 *
 * SHIELD: usage metering — the API. GET /api/usage needs `billing.read` on
 * the caller's organisation role, reads only the caller's current
 * organisation (an id in the request is never read), and refuses a malformed
 * `months`. POST /api/usage/cron answers only the cron secret. The daily job
 * is registered against a cron-only route.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/usage/store", () => ({ usageView: jest.fn() }));
jest.mock("@/lib/usage/job", () => ({ runUsageMetering: jest.fn(async () => ({ month: "2026-10", organisations: 1, snapshots: 1, failed: 0, alerts: 0 })) }));

import { readFileSync } from "fs";
import { join } from "path";
import * as Usage from "@/app/api/usage/route";
import * as Cron from "@/app/api/usage/cron/route";
import { CRON_JOB_ROUTES } from "@/constants/route";
import { USAGE_CRON_ID, USAGE_CRON_ROUTE, restoreUsageCron } from "@/lib/usage/cron";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { usageView } from "@/lib/usage/store";
import { runUsageMetering } from "@/lib/usage/job";
import { API_MODULE_ROUTES } from "@/lib/modules/routes";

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

const mocked = <T,>(fn: T) => fn as unknown as jest.Mock;
const as = (permissions: string[] | null, organisationId = "org_a") =>
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_a", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
const get = (query = "") => (Usage.GET as any)(new Request(`http://localhost/api/usage${query}`), {});
const view = (history: number) => ({
	month: "2026-10",
	current: null,
	history: Array.from({ length: history }, (_, i) => ({ month: `2025-${String(12 - i).padStart(2, "0")}` })),
	allowances: { source: "none", users: null, apps: null },
	measured: { scope: "organisation", monitoredPeople: 0, productionApps: 0 },
	meters: {},
	warnPercent: 90,
	bufferPercent: 10,
});

beforeEach(() => {
	jest.clearAllMocks();
	delete process.env.CRON_JOB_SECRET;
	mocked(usageView).mockResolvedValue(view(12));
});

describe("GET /api/usage", () => {
	it("needs a signed-in caller with billing.read", async () => {
		as(null);
		expect((await get()).status).toBe(401);
		as(["dashboard.read"]);
		expect((await get()).status).toBe(403);
		expect(usageView).not.toHaveBeenCalled();
	});

	it("reads the caller's own organization, whatever the request names", async () => {
		as(["billing.read"], "org_mine");
		const response = await get("?organisationId=org_other");
		expect(response.status).toBe(200);
		expect(usageView).toHaveBeenCalledWith("org_mine");
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it("returns up to `months` earlier months, and refuses a malformed value", async () => {
		as(["billing.read"]);
		expect((await (await get("?months=3")).json()).data.history).toHaveLength(3);
		for (const bad of ["0", "13", "abc", "1.5", "-1", ""]) {
			expect((await get(`?months=${bad}`)).status).toBe(400);
		}
	});

	it("a failed read is a 500 with a plain message, not the error", async () => {
		as(["billing.read"]);
		mocked(usageView).mockRejectedValue(new Error("connection string with secrets"));
		const response = await get();
		expect(response.status).toBe(500);
		expect(JSON.stringify(await response.json())).not.toMatch(/secrets/);
	});
});

describe("POST /api/usage/cron", () => {
	it("refuses anything without the cron secret", async () => {
		process.env.CRON_JOB_SECRET = "cron-test-value";
		const response = await Cron.POST(new Request("http://localhost/api/usage/cron", { method: "POST" }));
		expect(response.status).toBe(401);
		expect(runUsageMetering).not.toHaveBeenCalled();
		const wrong = await Cron.POST(new Request("http://localhost/api/usage/cron", { method: "POST", headers: { "X-CRON-JOB": "nope" } }));
		expect(wrong.status).toBe(401);
	});

	it("runs the job with the secret", async () => {
		process.env.CRON_JOB_SECRET = "cron-test-value";
		const response = await Cron.POST(new Request("http://localhost/api/usage/cron", { method: "POST", headers: { "X-CRON-JOB": "cron-test-value" } }));
		expect(response.status).toBe(200);
		expect(runUsageMetering).toHaveBeenCalledTimes(1);
	});
});

describe("the usage job", () => {
	it("registers daily against a cron-only route, idempotently", async () => {
		await restoreUsageCron("http://localhost:3000");
		await restoreUsageCron("http://localhost:3000");
		expect(CRON_JOB_ROUTES).toContain(USAGE_CRON_ROUTE);
		expect(upsertJob).toHaveBeenCalledWith(
			expect.objectContaining({
				id: USAGE_CRON_ID,
				schedule: "41 0 * * *",
				envVars: { API_URL: "http://localhost:3000", CRON_ID: USAGE_CRON_ID },
				scriptPath: expect.stringMatching(/scripts\/usage\/tick\.js$/),
			})
		);
	});

	it("the script posts only to the usage route, with the cron secret", () => {
		const script = readFileSync(join(__dirname, "../../../../../scripts/usage/tick.js"), "utf8");
		expect(script).toContain("/api/usage/cron");
		expect(script).toContain('"X-CRON-JOB": process.env.CRON_JOB_SECRET');
		expect(script).toContain('redirect: "manual"');
	});

	it("the routes are platform (core), whatever modules are held", () => {
		expect(API_MODULE_ROUTES).toContainEqual({ path: "/api/usage", module: "core" });
	});
});
