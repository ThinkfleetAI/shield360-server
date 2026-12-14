/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — the missed-threats API: collector.read, the caller's
 * own environment only, and the detector job answers only the cron.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockView = jest.fn(async (db: string) => ({ for: db, findings: [] }));
const mockScans = jest.fn(async () => ({ due: 0 }));
jest.mock("@/lib/security/missed-threats/scan", () => ({ getMissedThreats: (db: string) => mockView(db), runDueMissedThreatScans: () => mockScans() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: async ({ where }: { where: { id: string } }) => ({ db_a: { projectId: "p_a", project: { organisationId: "org_a" } }, db_b: { projectId: "p_b", project: { organisationId: "org_b" } } })[where.id] ?? null },
		user: { findUnique: async () => ({ email: "a@acme.test" }) },
	},
}));

class FullResponse {
	status: number;
	private body: unknown;
	headers = new Headers();
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

import * as Route from "@/app/api/security/missed-threats/route";
import * as Cron from "@/app/api/analyst/missed-threats/cron/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";

const as = (permissions: string[] | null, tenant = "db_a") => {
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, tenant]);
};
const get = () => new Request("http://localhost/api/security/missed-threats?databaseConfigId=db_b");

beforeEach(() => jest.clearAllMocks());

it("needs collector.read and answers for the caller's own environment", async () => {
	as(null);
	expect((await Route.GET(get())).status).toBe(401);
	as(["logs.read"]);
	expect((await Route.GET(get())).status).toBe(403);
	as(["collector.read"]);
	expect((await Route.GET(get())).status).toBe(200);
	expect(mockView).toHaveBeenCalledWith("db_a");
	as(["collector.read"], "db_b");
	expect((await Route.GET(get())).status).toBe(403);
});

it("runs the detectors only for the cron", async () => {
	const prev = process.env.CRON_JOB_SECRET;
	process.env.CRON_JOB_SECRET = "s3";
	expect((await Cron.POST(new Request("http://localhost/x", { method: "POST" }))).status).toBe(401);
	expect((await Cron.POST(new Request("http://localhost/x", { method: "POST", headers: { "X-CRON-JOB": "s3" } }))).status).toBe(200);
	expect(mockScans).toHaveBeenCalledTimes(1);
	process.env.CRON_JOB_SECRET = prev;
});
