/**
 * @jest-environment node
 */
const mockPrisma = {
	organisationUser: { count: jest.fn() },
	organisationInvitedUser: { count: jest.fn() },
	project: { count: jest.fn() },
	collectorDevice: { count: jest.fn() },
	databaseConfig: { findUnique: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const mockUsesBase316 = jest.fn(() => true);
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => mockUsesBase316() }));
const mockResolve = jest.fn();
jest.mock("@/lib/base316/plan-record", () => {
	const actual = jest.requireActual("@/lib/base316/plan-record");
	return { ...actual, resolvePlanRecord: (...a: unknown[]) => mockResolve(...a) };
});
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: (id: string) => id === "demo" }));

import {
	assertPlanLimit,
	checkDeviceLimitForConfig,
	checkPlanLimit,
	isPlanLimitError,
	planLimitResponse,
	PlanLimitError,
} from "@/lib/billing/limits";
import { memberGuardFor } from "@/lib/base316/plans";

const env = { ...process.env };
const record = (over: Record<string, unknown> = {}) => ({
	organisationId: "org-1",
	plan: "personal",
	status: "active",
	seats: null,
	limitOverrides: null,
	currentPeriodEnd: null,
	trialEndsAt: null,
	cancelAtPeriodEnd: false,
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...env, SHIELD360_EDITION: "cloud" };
	mockUsesBase316.mockReturnValue(true);
	mockResolve.mockResolvedValue(record());
	mockPrisma.organisationUser.count.mockResolvedValue(1);
	mockPrisma.organisationInvitedUser.count.mockResolvedValue(0);
	mockPrisma.project.count.mockResolvedValue(1);
	mockPrisma.collectorDevice.count.mockResolvedValue(0);
});
afterAll(() => {
	process.env = env;
});

describe("outside the hosted SaaS", () => {
	it.each(["oss", "enterprise"])("never limits anything in the %s edition, and reads nothing", async (edition) => {
		process.env.SHIELD360_EDITION = edition;
		expect(await checkPlanLimit("org-1", "seats")).toBeNull();
		expect(await checkPlanLimit("org-1", "projects", 50)).toBeNull();
		expect(await checkDeviceLimitForConfig("cfg-1")).toBeNull();
		await expect(assertPlanLimit("org-1", "devices", 1000)).resolves.toBeUndefined();
		expect(mockResolve).not.toHaveBeenCalled();
		expect(mockPrisma.organisationUser.count).not.toHaveBeenCalled();
		expect(mockPrisma.databaseConfig.findUnique).not.toHaveBeenCalled();
	});

	it("never limits a cloud build that has no Base316 configured", async () => {
		mockUsesBase316.mockReturnValue(false);
		expect(await checkPlanLimit("org-1", "seats")).toBeNull();
		expect(mockResolve).not.toHaveBeenCalled();
	});
});

describe("Personal", () => {
	it("allows the one seat it has and refuses a second", async () => {
		expect(await checkPlanLimit("org-1", "seats")).toEqual({ resource: "seats", allowed: 1, used: 1 });
		mockPrisma.organisationUser.count.mockResolvedValue(0);
		expect(await checkPlanLimit("org-1", "seats")).toBeNull();
	});

	it("counts outstanding invitations as seats", async () => {
		mockPrisma.organisationUser.count.mockResolvedValue(0);
		mockPrisma.organisationInvitedUser.count.mockResolvedValue(1);
		expect(await checkPlanLimit("org-1", "seats")).not.toBeNull();
	});

	it("refuses a second project", async () => {
		expect(await checkPlanLimit("org-1", "projects")).toEqual({ resource: "projects", allowed: 1, used: 1 });
	});

	it("refuses a device past the cap, counting only devices that are not revoked", async () => {
		// Free is one computer.
		mockPrisma.collectorDevice.count.mockResolvedValue(1);
		expect(await checkPlanLimit("org-1", "devices")).toEqual({ resource: "devices", allowed: 1, used: 1 });
		expect(mockPrisma.collectorDevice.count.mock.calls[0][0].where.revokedAt).toBeNull();
	});
});

describe("Team and Enterprise", () => {
	// The Team quantity is monitored people; dashboard members are free and
	// only meet the abuse guard (was: capped at the quantity, 4 here).
	it("guards Team dashboard members well above the monitored people bought, counting invitations", async () => {
		mockResolve.mockResolvedValue(record({ plan: "team", seats: 4 }));
		const guard = memberGuardFor(4);
		mockPrisma.organisationUser.count.mockResolvedValue(guard - 1);
		expect(await checkPlanLimit("org-1", "seats")).toBeNull();
		mockPrisma.organisationInvitedUser.count.mockResolvedValue(1);
		expect(await checkPlanLimit("org-1", "seats")).toEqual({ resource: "seats", allowed: guard, used: guard });
	});

	it("does not limit Enterprise unless the contract does", async () => {
		mockResolve.mockResolvedValue(record({ plan: "enterprise" }));
		mockPrisma.organisationUser.count.mockResolvedValue(10_000);
		expect(await checkPlanLimit("org-1", "seats")).toBeNull();
		mockResolve.mockResolvedValue(record({ plan: "enterprise", limitOverrides: { seats: 100 } }));
		expect(await checkPlanLimit("org-1", "seats")).toEqual({ resource: "seats", allowed: 100, used: 10_000 });
	});
});

describe("after a downgrade", () => {
	it("keeps everything but refuses growth; an outstanding invitation is refused only when over", async () => {
		mockResolve.mockResolvedValue(record({ plan: "team", seats: 5, status: "canceled" }));
		mockPrisma.organisationUser.count.mockResolvedValue(4);
		// Personal applies: four members is over one seat.
		expect(await checkPlanLimit("org-1", "seats", 0)).toEqual({ resource: "seats", allowed: 1, used: 4 });
		mockPrisma.organisationUser.count.mockResolvedValue(1);
		expect(await checkPlanLimit("org-1", "seats", 0)).toBeNull();
	});
});

describe("when the plan cannot be known", () => {
	it("does not enforce, rather than charging an outage to the customer", async () => {
		mockResolve.mockResolvedValue(null);
		mockPrisma.organisationUser.count.mockResolvedValue(99);
		expect(await checkPlanLimit("org-1", "seats")).toBeNull();
	});

	it("never limits the demo organization", async () => {
		expect(await checkPlanLimit("demo", "seats")).toBeNull();
		expect(mockResolve).not.toHaveBeenCalled();
	});
});

describe("errors and responses", () => {
	it("throws a PlanLimitError the routes turn into a 402 with an upgrade flag", async () => {
		const error = await assertPlanLimit("org-1", "projects").catch((e) => e);
		expect(isPlanLimitError(error)).toBe(true);
		const response = planLimitResponse(error as PlanLimitError);
		expect(response.status).toBe(402);
		const body = await response.json();
		expect(body).toMatchObject({ upgrade: true, limit: "projects", allowed: 1 });
		expect(body.err).toContain("1 project");
	});

	it("finds the organization of a database config for the device limit", async () => {
		mockPrisma.databaseConfig.findUnique.mockResolvedValue({ project: { organisationId: "org-1" } });
		mockPrisma.collectorDevice.count.mockResolvedValue(3);
		expect(await checkDeviceLimitForConfig("cfg-1")).toMatchObject({ resource: "devices" });
		mockPrisma.databaseConfig.findUnique.mockResolvedValue(null);
		expect(await checkDeviceLimitForConfig("cfg-x")).toBeNull();
	});
});
