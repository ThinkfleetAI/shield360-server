/** @jest-environment node */
const mockUser = jest.fn();
const mockAccounts = jest.fn();
const mockMemberships = jest.fn();
const mockUpdate = jest.fn();
const mockLead = jest.fn();
const mockLeadUpdate = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return {
			user: { findUnique: (...a: unknown[]) => mockUser(...a) },
			account: { count: (...a: unknown[]) => mockAccounts(...a) },
			organisationUser: {
				findMany: (...a: unknown[]) => mockMemberships(...a),
				update: (...a: unknown[]) => mockUpdate(...a),
			},
			demoLead: {
				findUnique: (...a: unknown[]) => mockLead(...a),
				update: (...a: unknown[]) => mockLeadUpdate(...a),
			},
		};
	},
}));
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: (...a: unknown[]) => mockConsume(...a) }) }));

import { authorizeDemoVisitor } from "@/lib/demo/sign-in";
import { hashPass } from "@/lib/demo/leads";

const DEMO_ORG = "demoorg_northwind01";
const DEMO_USER = "demouser_northwind01";
const saved = { ...process.env };

beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_DEMO_ORGANISATION_ID = DEMO_ORG;
	process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;
	mockConsume.mockResolvedValue({ allowed: true, remaining: 10, resetMs: 1000 });
	mockUser.mockResolvedValue({ id: DEMO_USER, email: "visitor@demo.shield360.invalid", name: "Demo Visitor", password: null });
	mockAccounts.mockResolvedValue(0);
	mockMemberships.mockResolvedValue([{ id: "m1", organisationId: DEMO_ORG, isCurrent: true }]);
	delete process.env.SHIELD360_DEMO_GATED;
});
afterAll(() => {
	process.env = saved;
});

describe("signing a visitor in to the demo", () => {
	it("answers with the configured demo user", async () => {
		expect(await authorizeDemoVisitor()).toEqual({ id: DEMO_USER, email: "visitor@demo.shield360.invalid", name: "Demo Visitor" });
		expect(mockUser).toHaveBeenCalledWith(expect.objectContaining({ where: { id: DEMO_USER } }));
	});

	it("refuses when the demo is not configured, or outside the cloud edition", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		expect(await authorizeDemoVisitor()).toBeNull();
		process.env.SHIELD360_EDITION = "cloud";
		delete process.env.SHIELD360_DEMO_ORGANISATION_ID;
		expect(await authorizeDemoVisitor()).toBeNull();
		expect(mockUser).not.toHaveBeenCalled();
	});

	it("refuses when the demo user also belongs to another organization", async () => {
		mockMemberships.mockResolvedValue([
			{ id: "m1", organisationId: DEMO_ORG, isCurrent: true },
			{ id: "m2", organisationId: "customer-org-1", isCurrent: false },
		]);
		expect(await authorizeDemoVisitor()).toBeNull();
	});

	it("refuses when the demo user's only membership is not the demo organization", async () => {
		mockMemberships.mockResolvedValue([{ id: "m2", organisationId: "customer-org-1", isCurrent: true }]);
		expect(await authorizeDemoVisitor()).toBeNull();
	});

	it("refuses a demo user somebody could sign in as some other way", async () => {
		mockAccounts.mockResolvedValue(1);
		expect(await authorizeDemoVisitor()).toBeNull();
		mockAccounts.mockResolvedValue(0);
		mockUser.mockResolvedValue({ id: DEMO_USER, email: "x@demo.invalid", name: null, password: "$2a$hash" });
		expect(await authorizeDemoVisitor()).toBeNull();
	});

	it("refuses when the user does not exist or the database fails", async () => {
		mockUser.mockResolvedValue(null);
		expect(await authorizeDemoVisitor()).toBeNull();
		mockUser.mockRejectedValue(new Error("down"));
		expect(await authorizeDemoVisitor()).toBeNull();
	});

	it("refuses past the hourly cap, but a limiter fault does not take the demo down", async () => {
		mockConsume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 1000 });
		expect(await authorizeDemoVisitor()).toBeNull();
		mockConsume.mockRejectedValue(new Error("redis down"));
		expect(await authorizeDemoVisitor()).not.toBeNull();
	});

	describe("per-address limit", () => {
		const fromAlb = (forwarded: string) => ({ headers: { "x-forwarded-for": forwarded } });
		const keys = () => mockConsume.mock.calls.map((call) => call[0]);

		it("limits each address, about ten an hour, before the platform-wide cap", async () => {
			await authorizeDemoVisitor(fromAlb("203.0.113.7"));
			expect(mockConsume.mock.calls[0]).toEqual(["demo:sign-in:203.0.113.7", 10, 3600000]);
			expect(mockConsume.mock.calls[1]).toEqual(["demo:sign-in", 5000, 3600000]);
		});

		it("refuses an address past its limit without using up the platform-wide cap", async () => {
			mockConsume.mockImplementation(async (key: string) => ({ allowed: key === "demo:sign-in", remaining: 0, resetMs: 1 }));
			expect(await authorizeDemoVisitor(fromAlb("203.0.113.7"))).toBeNull();
			expect(keys()).toEqual(["demo:sign-in:203.0.113.7"]);
			expect(mockUser).not.toHaveBeenCalled();
		});

		it("keys on the address the load balancer appended, so a forged header buys nothing", async () => {
			await authorizeDemoVisitor(fromAlb("1.2.3.4, 198.51.100.9"));
			await authorizeDemoVisitor(fromAlb("5.6.7.8, 198.51.100.9"));
			await authorizeDemoVisitor({ headers: { "x-forwarded-for": "198.51.100.9", "x-real-ip": "9.9.9.9" } });
			expect(keys().filter((k: string) => k !== "demo:sign-in")).toEqual([
				"demo:sign-in:198.51.100.9",
				"demo:sign-in:198.51.100.9",
				"demo:sign-in:198.51.100.9",
			]);
		});

		it("puts callers without a trusted address in one shared bucket", async () => {
			await authorizeDemoVisitor({ headers: { "x-real-ip": "9.9.9.9" } });
			await authorizeDemoVisitor(undefined);
			expect(keys().filter((k: string) => k !== "demo:sign-in")).toEqual(["demo:sign-in:unknown", "demo:sign-in:unknown"]);
		});

		it("takes its limits from the deployment", async () => {
			process.env.SHIELD360_DEMO_SIGNINS_PER_IP_PER_HOUR = "3";
			process.env.SHIELD360_DEMO_SIGNINS_PER_HOUR = "100";
			await authorizeDemoVisitor(fromAlb("203.0.113.7"));
			expect(mockConsume.mock.calls.map((call) => call[1])).toEqual([3, 100]);
			delete process.env.SHIELD360_DEMO_SIGNINS_PER_IP_PER_HOUR;
			delete process.env.SHIELD360_DEMO_SIGNINS_PER_HOUR;
		});
	});

	it("makes the demo organization current when it is not", async () => {
		mockMemberships.mockResolvedValue([{ id: "m1", organisationId: DEMO_ORG, isCurrent: false }]);
		expect(await authorizeDemoVisitor()).not.toBeNull();
		expect(mockUpdate).toHaveBeenCalledWith({ where: { id: "m1" }, data: { isCurrent: true } });
	});
});

// SHIELD: gated demo — the pass is checked in the provider itself.
describe("a gated demo", () => {
	const PASS = "valid-pass-0123456789abcdef";

	beforeEach(() => {
		process.env.SHIELD360_DEMO_GATED = "1";
		mockLead.mockImplementation(async ({ where }: { where: { passHash: string } }) =>
			where.passHash === hashPass(PASS) ? { id: "lead-1", expiresAt: new Date(Date.now() + 60_000), firstVisitAt: null } : null
		);
	});

	it("refuses a visitor without a pass, or with one that is not valid", async () => {
		expect(await authorizeDemoVisitor()).toBeNull();
		expect(await authorizeDemoVisitor(undefined, "not-a-real-pass-at-all")).toBeNull();
		expect(await authorizeDemoVisitor(undefined, "x")).toBeNull();
		expect(mockUser).not.toHaveBeenCalled();
	});

	it("refuses an expired pass", async () => {
		mockLead.mockResolvedValue({ id: "lead-1", expiresAt: new Date(Date.now() - 1), firstVisitAt: null });
		expect(await authorizeDemoVisitor(undefined, PASS)).toBeNull();
	});

	it("signs in with a valid pass and records the visit", async () => {
		expect(await authorizeDemoVisitor(undefined, PASS)).toMatchObject({ id: DEMO_USER });
		expect(mockLeadUpdate).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: "lead-1" }, data: expect.objectContaining({ visits: { increment: 1 } }) })
		);
	});

	it("still answers only with the demo user, whatever the pass", async () => {
		expect((await authorizeDemoVisitor(undefined, PASS))?.id).toBe(DEMO_USER);
	});
});
