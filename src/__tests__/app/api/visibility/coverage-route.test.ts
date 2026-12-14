/**
 * @jest-environment node
 *
 * SHIELD: enforcement coverage's API. Reading it needs "View computers and
 * people"; the environment is the caller's own, resolved from the session,
 * and the device query is scoped to it and to devices still enrolled. A caller
 * with no environment is refused rather than read unscoped.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		collectorDevice: { findMany: jest.fn() },
		databaseConfig: { findUnique: jest.fn() },
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/entitlements", () => ({ entitled: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/identity/read", () => ({ directoryByUser: jest.fn(async () => new Map()) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));

import prisma from "@/lib/prisma";
import * as CoverageRoute from "@/app/api/visibility/coverage/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

const Route = CoverageRoute as any;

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

const db = prisma as unknown as { collectorDevice: { findMany: jest.Mock } };
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const get = () => new Request("http://localhost/api/visibility/coverage?databaseConfigId=cfg_other", { method: "GET" });

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
}

beforeEach(() => {
	jest.clearAllMocks();
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	db.collectorDevice.findMany.mockResolvedValue([
		{
			id: "dev_a",
			kind: "machine",
			hostname: "JO-MBP",
			username: "jo",
			osType: "darwin",
			collectorVersion: "1.2.3",
			enrolledAt: new Date("2026-10-01T00:00:00Z"),
			lastSeenAt: new Date(),
			codingAgents: ["cursor"],
			codingHooks: [],
			codingHooksReportedAt: new Date(),
		},
	]);
});

describe("GET /api/visibility/coverage", () => {
	it("returns the caller's environment's coverage, never another's", async () => {
		as(Array.from(role("viewer")));
		const res = await Route.GET(get(), {});
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.devices).toHaveLength(1);
		expect(body.data.devices[0]).toMatchObject({ id: "dev_a", state: "active", hooks: "missing", hooksMissing: ["cursor"] });
		expect(body.data.people[0]).toMatchObject({ name: "jo", state: "partial" });
		// The query parameter is ignored: the tenant is the session's.
		expect(db.collectorDevice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "cfg_a", revokedAt: null } }));
	});

	it("refuses a caller without collector.read", async () => {
		as([]);
		const res = await Route.GET(get(), {});
		expect([401, 403]).toContain(res.status);
		expect(db.collectorDevice.findMany).not.toHaveBeenCalled();
	});

	it("refuses when no environment resolves, rather than reading unscoped", async () => {
		as(Array.from(role("viewer")));
		mocked(resolveCollectorTenant).mockResolvedValue(["No database configuration is selected.", null]);
		const res = await Route.GET(get(), {});
		expect(res.status).toBe(403);
		expect(db.collectorDevice.findMany).not.toHaveBeenCalled();
	});

	it("says it failed without leaking the error", async () => {
		as(Array.from(role("viewer")));
		db.collectorDevice.findMany.mockRejectedValue(new Error("connection refused at 10.0.0.1"));
		const res = await Route.GET(get(), {});
		expect(res.status).toBe(500);
		expect(JSON.stringify(await res.json())).not.toContain("10.0.0.1");
	});
});
