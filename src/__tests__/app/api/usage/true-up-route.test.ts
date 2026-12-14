/**
 * @jest-environment node
 *
 * SHIELD: usage true-up — GET /api/usage/true-up needs `billing.read` on the
 * caller's organisation role, reads only the caller's current organisation
 * (an id in the request is never read), and adds the reporting status and
 * the statement download only on a self-hosted install. The store reads the
 * organisation's own rows, or the install's where a licence covers it, and
 * never takes application names from the install-wide row.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/admin-access", () => ({ refuseUnlessLicenseAdmin: jest.fn(async () => null) }));
jest.mock("@/lib/usage/reporting", () => ({ usageReportingStatus: jest.fn() }));

const mockSnapshots: { id: string; organisationId: string | null; month: string; monitoredPeople: number; apps: { name: string; calls: number }[] }[] = [];
const mockFindMany = jest.fn(async ({ where }: any) =>
	mockSnapshots
		.filter((row) => (where.id ? where.id.in.includes(row.id) : row.organisationId === where.organisationId && where.month.in.includes(row.month)))
		.map((row) => ({
			...row,
			peopleBySource: { machine: row.monitoredPeople, browser: 0, gateway: 0 },
			unattributedPeople: 0,
			productionApps: row.apps.length,
			appCalls: BigInt(10),
			final: false,
			computedAt: new Date("2026-11-02T00:41:00Z"),
		}))
);
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { usageSnapshot: { findMany: (args: unknown) => mockFindMany(args) } } }));
const mockLicense = { status: { license: null as unknown } };
jest.mock("@/lib/licensing/status", () => ({ getLicenseStatus: jest.fn(async () => mockLicense.status) }));
const mockGrants = { grants: [] as unknown[] };
jest.mock("@/lib/modules/entitlements", () => ({
	moduleChannel: jest.fn(() => (process.env.SHIELD360_DEPLOYMENT === "self-hosted" ? "self-hosted" : "hosted")),
	entitlementsFor: jest.fn(async () => ({ grants: mockGrants.grants })),
}));

import * as TrueUp from "@/app/api/usage/true-up/route";
import { refuseUnlessLicenseAdmin } from "@/lib/licensing/admin-access";
import { API_MODULE_ROUTES, PAGE_MODULE_ROUTES } from "@/lib/modules/routes";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { usageReportingStatus } from "@/lib/usage/reporting";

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
const as = (permissions: string[] | null, organisationId: string | null = "org_a") =>
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_a", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
const get = (query = "") => (TrueUp.GET as any)(new Request(`http://localhost/api/usage/true-up${query}`), {});
const month = new Date().toISOString().slice(0, 7);

beforeEach(() => {
	jest.clearAllMocks();
	mockSnapshots.length = 0;
	mockLicense.status = { license: null };
	mockGrants.grants = [];
	delete process.env.SHIELD360_DEPLOYMENT;
	mocked(refuseUnlessLicenseAdmin).mockResolvedValue(null);
	mocked(usageReportingStatus).mockResolvedValue({ state: "on", lastSentAt: "2026-11-14T01:00:00.000Z" });
});

describe("GET /api/usage/true-up", () => {
	it("needs a signed-in caller with billing.read and an organization", async () => {
		as(null);
		expect((await get()).status).toBe(401);
		as(["dashboard.read"]);
		expect((await get()).status).toBe(403);
		as(["billing.read"], null);
		expect((await get()).status).toBe(403);
		expect(mockFindMany).not.toHaveBeenCalled();
	});

	it("reads the caller's own organization, whatever the request names (hosted)", async () => {
		mockSnapshots.push(
			{ id: `org_mine:${month}`, organisationId: "org_mine", month, monitoredPeople: 30, apps: [{ name: "mine", calls: 5 }] },
			{ id: `org_other:${month}`, organisationId: "org_other", month, monitoredPeople: 999, apps: [{ name: "theirs", calls: 9 }] }
		);
		mockGrants.grants = [{ module: "security", source: "subscription", seats: 25, startsAt: null, endsAt: "2027-01-31T00:00:00.000Z" }];
		as(["billing.read"], "org_mine");
		const response = await get("?organisationId=org_other");
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		const { data } = await response.json();
		for (const call of mockFindMany.mock.calls) expect(call[0].where.organisationId).toBe("org_mine");
		expect(JSON.stringify(data)).not.toMatch(/theirs|999/);
		expect(data).toMatchObject({ channel: "hosted", scope: "organisation", source: "plan", contractEndsAt: "2027-01-31T00:00:00.000Z", reporting: null, canDownloadStatement: false });
		expect(data.users).toEqual({ applies: "applies", licensed: 25, allowed: 28 });
		expect(data.quarters[0].users).toMatchObject({ peak: 30, over: true, additional: 5 });
		expect(usageReportingStatus).not.toHaveBeenCalled();
	});

	it("self-hosted: install-wide counts, the organization's own application names, reporting and the statement", async () => {
		process.env.SHIELD360_DEPLOYMENT = "self-hosted";
		mockLicense.status = { license: { users: 100, apps: 5, expiresAt: "2027-06-30T00:00:00.000Z" } };
		mockSnapshots.push(
			{ id: `deployment:${month}`, organisationId: null, month, monitoredPeople: 120, apps: [{ name: "other-org-app", calls: 50 }] },
			{ id: `org_a:${month}`, organisationId: "org_a", month, monitoredPeople: 20, apps: [{ name: "org-a-app", calls: 3 }] }
		);
		as(["billing.read"], "org_a");
		const { data } = await (await get()).json();
		expect(data).toMatchObject({ channel: "self-hosted", scope: "deployment", contractEndsAt: "2027-06-30T00:00:00.000Z", canDownloadStatement: true });
		expect(data.reporting).toMatchObject({ state: "on" });
		expect(data.latest.monitoredPeople).toBe(120);
		expect(data.topApps.apps).toEqual([{ name: "org-a-app", calls: 3 }]);
		expect(data.quarters[0].users).toMatchObject({ peak: 120, allowed: 110, over: true, additional: 20 });
	});

	it("self-hosted company-wide license: no user true-up", async () => {
		process.env.SHIELD360_DEPLOYMENT = "self-hosted";
		mockLicense.status = { license: { companyWide: { headcount: 400 }, expiresAt: "2027-06-30T00:00:00.000Z" } };
		mockSnapshots.push({ id: `deployment:${month}`, organisationId: null, month, monitoredPeople: 5000, apps: [] });
		as(["billing.read"]);
		const { data } = await (await get()).json();
		expect(data.users.applies).toBe("company_wide");
		expect(data.companyWide).toEqual({ terms: { headcount: 400 }, headcount: 400 });
		expect(data.quarters[0].due).toBe(false);
	});

	it("does not offer the statement to a caller who is not a license admin", async () => {
		process.env.SHIELD360_DEPLOYMENT = "self-hosted";
		mocked(refuseUnlessLicenseAdmin).mockResolvedValue(new FullResponse({}, { status: 403 }));
		as(["billing.read"]);
		const { data } = await (await get()).json();
		expect(data.canDownloadStatement).toBe(false);
	});

	it("a failed read is a 500 with a plain message, not the error", async () => {
		mockFindMany.mockRejectedValueOnce(new Error("connection string with secrets"));
		as(["billing.read"]);
		const response = await get();
		expect(response.status).toBe(500);
		expect(JSON.stringify(await response.json())).not.toMatch(/secrets/);
	});

	it("the page and the route are platform (core)", () => {
		expect(API_MODULE_ROUTES).toContainEqual({ path: "/api/usage/true-up", module: "core" });
		expect(PAGE_MODULE_ROUTES).toContainEqual({ path: "/settings/true-up", module: "core" });
	});
});
