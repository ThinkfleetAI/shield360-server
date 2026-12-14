/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — the log patterns API: who may read the digest and ask
 * for labels, that the environment is the caller's own whatever the request
 * says, that malformed input is refused, and that the job answers only the cron.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: (h: unknown) => h }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockDigest = jest.fn(async (scope: { databaseConfigId: string }) => ({ headline: "ok", for: scope.databaseConfigId }));
jest.mock("@/lib/platform/analyst/log-patterns/digest", () => ({ getLogPatternDigest: (scope: { databaseConfigId: string }) => mockDigest(scope) }));
const mockLabel = jest.fn(async (scope: { databaseConfigId: string }) => ({ ok: true, for: scope.databaseConfigId }));
jest.mock("@/lib/platform/analyst/log-patterns/on-demand", () => ({ labelOnDemand: (scope: { databaseConfigId: string }) => mockLabel(scope) }));
const mockScans = jest.fn(async () => ({ due: 0 }));
jest.mock("@/lib/platform/analyst/log-patterns/scan", () => ({ runDuePatternScans: () => mockScans() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: {
			findUnique: async ({ where }: { where: { id: string } }) =>
				({ cfg_a: { projectId: "proj_a", project: { organisationId: "org_a" } }, cfg_b: { projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id] ?? null,
		},
		user: { findUnique: async () => ({ email: "a@acme.test" }) },
	},
}));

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

import * as Route from "@/app/api/analyst/log-patterns/route";
import * as Cron from "@/app/api/analyst/log-patterns/cron/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";

const mocked = (fn: unknown) => fn as jest.Mock;
function as(permissions: string[] | null, tenant = "cfg_a") {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "u", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
	mocked(resolveCollectorTenant).mockResolvedValue([null, tenant]);
}
const get = (q = "") => new Request(`http://localhost/api/analyst/log-patterns${q}`);
const post = (body: string) => new Request("http://localhost/api/analyst/log-patterns", { method: "POST", headers: { "Content-Type": "application/json" }, body });

beforeEach(() => jest.clearAllMocks());

it("refuses a caller who is not signed in or may not read logs", async () => {
	as(null);
	expect((await Route.GET(get())).status).toBe(401);
	as(["dashboard.read"]);
	expect((await Route.GET(get())).status).toBe(403);
	expect((await Route.POST(post('{"action":"label"}'))).status).toBe(403);
	expect(mockLabel).not.toHaveBeenCalled();
});

it("answers for the caller's own environment, never one named in the request", async () => {
	as(["logs.read"]);
	const res = await Route.GET(get("?minutes=60&databaseConfigId=cfg_b"));
	expect(res.status).toBe(200);
	expect(mockDigest).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "cfg_a", organisationId: "org_a" }));
});

it("refuses an environment of another organization", async () => {
	as(["logs.read"], "cfg_b");
	expect((await Route.GET(get())).status).toBe(403);
	expect((await Route.POST(post('{"action":"label"}'))).status).toBe(403);
	expect(mockLabel).not.toHaveBeenCalled();
});

it("refuses malformed JSON and unknown actions with 400", async () => {
	as(["logs.read"]);
	expect((await Route.POST(post("{not json"))).status).toBe(400);
	expect((await Route.POST(post('{"action":"unblock"}'))).status).toBe(400);
	expect((await Route.POST(post('{"action":"label"}'))).status).toBe(200);
	expect(mockLabel).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "cfg_a" }));
});

it("runs the scan only for the cron", async () => {
	const prev = process.env.CRON_JOB_SECRET;
	process.env.CRON_JOB_SECRET = "s3";
	expect((await Cron.POST(new Request("http://localhost/x", { method: "POST" }))).status).toBe(401);
	expect(mockScans).not.toHaveBeenCalled();
	expect((await Cron.POST(new Request("http://localhost/x", { method: "POST", headers: { "X-CRON-JOB": "s3" } }))).status).toBe(200);
	process.env.CRON_JOB_SECRET = prev;
});
