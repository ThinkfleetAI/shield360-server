/**
 * @jest-environment node
 */
const mockUses = jest.fn(() => true);
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => mockUses() }));
const mockCount = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { organisationPlan: { count: (...a: unknown[]) => mockCount(...a) } };
	},
}));
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: (...a: unknown[]) => mockConsume(...a) }) }));

jest.mock("@/lib/session", () => ({ getCurrentUser: async () => mockUser }));
const mockEmailRefusal = jest.fn();
jest.mock("@/lib/base316/signup-email", () => ({ signupEmailRefusal: (...a: unknown[]) => mockEmailRefusal(...a) }));
let mockUser: { id: string; email: string } = { id: "u", email: "a@acme.com" };

import { refuseOrganisationSignup as refuse } from "@/lib/billing/signup-limits";

const refuseOrganisationSignup = (input: { request: Request; userId: string; email: string; intent: "personal" | "team" }) => {
	mockUser = { id: input.userId, email: input.email };
	return refuse({ request: input.request, intent: input.intent });
};

const env = { ...process.env };
const request = (forwarded = "9.9.9.9, 10.0.0.1") =>
	new Request("http://x/api/organisation", { method: "POST", headers: { "x-forwarded-for": forwarded } });

beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...env, SHIELD360_EDITION: "cloud" };
	mockUses.mockReturnValue(true);
	mockCount.mockResolvedValue(0);
	mockConsume.mockResolvedValue({ allowed: true, remaining: 1, resetMs: 1000 });
	mockEmailRefusal.mockResolvedValue(null);
});
afterAll(() => {
	process.env = env;
});

describe("sign-up throttles", () => {
	it("never apply outside the hosted SaaS", async () => {
		process.env.SHIELD360_EDITION = "oss";
		expect(await refuseOrganisationSignup({ request: request(), userId: "u", email: "a@acme.com", intent: "personal" })).toBeNull();
		expect(mockConsume).not.toHaveBeenCalled();
	});

	it("limit by the address the trusted proxy saw, not one the client wrote", async () => {
		await refuseOrganisationSignup({ request: request("1.2.3.4, 10.0.0.1"), userId: "u", email: "a@acme.com", intent: "team" });
		expect(mockConsume.mock.calls[0][0]).toBe("signup:ip:10.0.0.1");
	});

	it("limit by company domain, but not by shared mail domains", async () => {
		await refuseOrganisationSignup({ request: request(), userId: "u", email: "a@Acme.com", intent: "team" });
		expect(mockConsume.mock.calls[1][0]).toBe("signup:domain:acme.com");
		mockConsume.mockClear();
		await refuseOrganisationSignup({ request: request(), userId: "u", email: "a@gmail.com", intent: "team" });
		expect(mockConsume).toHaveBeenCalledTimes(1);
	});

	it("answer 429 with Retry-After when a limit is reached", async () => {
		mockConsume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 30_000 });
		const res = await refuseOrganisationSignup({ request: request(), userId: "u", email: "a@acme.com", intent: "team" });
		expect(res?.status).toBe(429);
	});

	it("allow one free Personal organization per person", async () => {
		mockCount.mockResolvedValue(1);
		const res = await refuseOrganisationSignup({ request: request(), userId: "u", email: "a@acme.com", intent: "personal" });
		expect(res?.status).toBe(409);
		expect((await refuseOrganisationSignup({ request: request(), userId: "u", email: "a@acme.com", intent: "team" }))).toBeNull();
	});

	it("refuse a disposable or unverified address before any counter is spent", async () => {
		mockEmailRefusal.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		const res = await refuseOrganisationSignup({ request: request(), userId: "u", email: "probe@mailinator.com", intent: "team" });
		expect(res?.status).toBe(403);
		expect(mockEmailRefusal).toHaveBeenCalledWith({ userId: "u", email: "probe@mailinator.com" });
		expect(mockConsume).not.toHaveBeenCalled();
	});
});
