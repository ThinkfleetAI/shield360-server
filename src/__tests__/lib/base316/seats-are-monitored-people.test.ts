/**
 * @jest-environment node
 */

// SHIELD: plans — the quantity a customer buys is monitored people (whose AI
// use is monitored); people who only view the dashboards are free. So a paid
// plan's dashboard-member cap is an abuse guard, never the quantity, while
// per-module seat warnings still compare monitored people to the quantity.

const mockPrisma = {
	organisationUser: { count: jest.fn() },
	organisationInvitedUser: { count: jest.fn() },
	project: { count: jest.fn() },
	collectorDevice: { count: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => true }));
const mockResolve = jest.fn();
jest.mock("@/lib/base316/plan-record", () => {
	const actual = jest.requireActual("@/lib/base316/plan-record");
	return { ...actual, resolvePlanRecord: (...a: unknown[]) => mockResolve(...a) };
});
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: () => false, DEMO_COLLEAGUE_ID_PREFIX: "demo-colleague-" }));

import type { OrganisationPlan } from "@prisma/client";
import { assertPlanLimit, checkPlanLimit, isPlanLimitError } from "@/lib/billing/limits";
import { PAID_MEMBER_ABUSE_GUARD, PLANS, limitsFor, memberGuardFor } from "@/lib/base316/plans";
import { snapshotOf } from "@/lib/base316/plan-record";
import { seatWarnings } from "@/lib/modules/seats";
import type { ModuleGrantView } from "@/lib/modules/entitlements";

const env = { ...process.env };
const record = (over: Record<string, unknown> = {}) =>
	({
		organisationId: "org-1",
		plan: "team",
		status: "active",
		seats: 200,
		base316PlanKey: "team_finance",
		base316SubscriptionCreatedAt: null,
		addOns: null,
		limitOverrides: null,
		currentPeriodEnd: null,
		trialEndsAt: null,
		cancelAtPeriodEnd: false,
		...over,
	}) as unknown as OrganisationPlan;

beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...env, SHIELD360_EDITION: "cloud" };
	delete process.env.SHIELD360_MEMBER_GUARD_FLOOR;
	delete process.env.SHIELD360_MEMBER_GUARD_PER_PERSON;
	mockPrisma.organisationInvitedUser.count.mockResolvedValue(0);
});
afterAll(() => {
	process.env = env;
});

describe("dashboard members are not capped by the monitored-people quantity", () => {
	it("lets a 200-person Team plan invite its 300th dashboard member", async () => {
		mockResolve.mockResolvedValue(record());
		mockPrisma.organisationUser.count.mockResolvedValue(250);
		mockPrisma.organisationInvitedUser.count.mockResolvedValue(49);
		expect(await checkPlanLimit("org-1", "seats")).toBeNull();
		await expect(assertPlanLimit("org-1", "seats")).resolves.toBeUndefined();
	});

	it("still applies the abuse guard far above the quantity", async () => {
		mockResolve.mockResolvedValue(record());
		// SHIELD: four-pillar billing — users are unlimited on paid plans: the guard is only against abuse.
		const guard = PAID_MEMBER_ABUSE_GUARD;
		mockPrisma.organisationUser.count.mockResolvedValue(guard);
		expect(await checkPlanLimit("org-1", "seats")).toEqual({ resource: "seats", allowed: guard, used: guard });
		const error = await assertPlanLimit("org-1", "seats").catch((e) => e);
		expect(isPlanLimitError(error)).toBe(true);
		expect(error.message).toContain("dashboard members");
		expect(error.message).not.toMatch(/upgrade/i);
	});

	it("gives a small paid plan the abuse guard (10,000), not its quantity", () => {
		expect(limitsFor({ plan: "team", seats: 2 }).seats).toBe(PAID_MEMBER_ABUSE_GUARD);
		expect(limitsFor({ plan: "team", seats: null }).seats).toBe(memberGuardFor(PLANS.team.defaultSeats || 0));
	});

	it("keeps scaling devices with the monitored people bought", () => {
		expect(limitsFor({ plan: "team", seats: 200 }).devices).toBe(200 * (PLANS.team.devicesPerSeat || 0));
	});

	it("lets the guard be tuned by environment, ignoring nonsense", () => {
		const low = { SHIELD360_PAID_MEMBER_GUARD: "1" };
		expect(memberGuardFor(200, { ...low, SHIELD360_MEMBER_GUARD_FLOOR: "500", SHIELD360_MEMBER_GUARD_PER_PERSON: "2" })).toBe(500);
		expect(memberGuardFor(200, { ...low, SHIELD360_MEMBER_GUARD_PER_PERSON: "3" })).toBe(600);
		expect(memberGuardFor(200, { ...low, SHIELD360_MEMBER_GUARD_FLOOR: "-1", SHIELD360_MEMBER_GUARD_PER_PERSON: "x" })).toBe(2000);
		expect(memberGuardFor(1, { SHIELD360_PAID_MEMBER_GUARD: "50000" })).toBe(50_000);
		expect(memberGuardFor(1, { SHIELD360_PAID_MEMBER_GUARD: "nonsense" })).toBe(PAID_MEMBER_ABUSE_GUARD);
	});
});

describe("Personal stays one person", () => {
	it("refuses a second dashboard member, with a message about the plan, not seats", async () => {
		mockResolve.mockResolvedValue(record({ plan: "personal", seats: null, base316PlanKey: "personal" }));
		mockPrisma.organisationUser.count.mockResolvedValue(1);
		expect(await checkPlanLimit("org-1", "seats")).toEqual({ resource: "seats", allowed: 1, used: 1 });
		const error = await assertPlanLimit("org-1", "seats").catch((e) => e);
		expect(isPlanLimitError(error)).toBe(true);
		expect(error.message).toContain("Personal is for one person");
	});
});

describe("module seat warnings still compare monitored people to the quantity", () => {
	const grantsOf = (snapshot: ReturnType<typeof snapshotOf>): ModuleGrantView[] =>
		snapshot.modules.map((module) => ({ module, source: "subscription", seats: snapshot.moduleSeats[module] ?? null, startsAt: null, endsAt: null }) as ModuleGrantView);

	it("names the quantity as the module's monitored people, independent of the member cap", () => {
		const snapshot = snapshotOf(record());
		expect(snapshot.moduleSeats.finance).toBe(200);
		expect(snapshot.limits.seats).toBeGreaterThan(200);
		const grants = grantsOf(snapshot);
		expect(seatWarnings(grants, { finance: 200 })).toEqual([]);
		expect(seatWarnings(grants, { finance: 201 })).toEqual([{ module: "finance", seats: 200, used: 201 }]);
	});
});
