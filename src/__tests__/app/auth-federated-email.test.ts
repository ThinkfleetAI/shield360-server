/** @jest-environment node */
// SHIELD: security — Google, GitHub and OIDC sign-ins are linked to an
// existing account by email only when the provider verified that email
// (lib/federated-email.ts); Base316 only when its session says so.
const mockAccountCreate = jest.fn();
const mockAccountFind = jest.fn();
const mockUserUpdateMany = jest.fn(async () => ({ count: 1 }));
jest.mock("@prisma/client", () => ({
	PrismaClient: jest.fn(() => ({
		account: { create: (...a: unknown[]) => mockAccountCreate(...a), findFirst: (...a: unknown[]) => mockAccountFind(...a) },
		user: { updateMany: (...a: unknown[]) => (mockUserUpdateMany as jest.Mock)(...a) },
	})),
}));
jest.mock("@next-auth/prisma-adapter", () => ({ PrismaAdapter: () => ({}) }));
const mockGetUserByEmail = jest.fn();
const mockCreateFederatedUser = jest.fn();
jest.mock("@/lib/user", () => ({
	createNewUser: jest.fn(),
	createFederatedUser: (...a: unknown[]) => mockCreateFederatedUser(...a),
	getUserByEmail: (...a: unknown[]) => mockGetUserByEmail(...a),
	updateUser: jest.fn(),
	doesPasswordMatches: jest.fn(),
	getUserById: jest.fn(),
}));
jest.mock("@/lib/registration", () => ({ mayCreateFederatedAccount: jest.fn(async () => true), REGISTRATION_CLOSED: "closed" }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { organisationUser: { findFirst: async () => null } } }));
jest.mock("@/lib/sso/enforcement", () => ({ ssoRequiredForEmail: jest.fn(async () => null), ssoRequiredFor: jest.fn(async () => null) }));
const mockResolveSession = jest.fn();
jest.mock("@/lib/base316/server", () => ({
	exchangeAuthCode: jest.fn(async () => ({ token: "b316-session", userId: "b316-user" })),
	resolveSession: (...a: unknown[]) => mockResolveSession(...a),
}));

process.env.SHIELD360_EDITION = "cloud";
process.env.BASE316_API_URL = "https://base316.test";
process.env.BASE316_PUBLISHABLE_KEY = "pk_test";
process.env.BASE316_SECRET_KEY = ["sk", "test"].join("_");

import { githubEmailVerified, providerVerifiedEmail } from "@/lib/federated-email";

const { authOptions } = require("@/app/auth");

const VICTIM = { id: "victim-1", email: "ceo@victim.test", name: "CEO", image: "i" };

const signIn = (provider: string, profile: Record<string, unknown>, email = VICTIM.email) =>
	authOptions.callbacks.signIn({
		user: { id: "provider-sub", email },
		account: { provider, type: "oauth", providerAccountId: "attacker-1", access_token: "gh-token" },
		profile,
	});

const githubEmails = (emails: unknown, ok = true) => {
	global.fetch = jest.fn(async () => ({ ok, json: async () => emails })) as never;
};

const realFetch = global.fetch;
beforeEach(() => {
	jest.clearAllMocks();
	mockAccountFind.mockResolvedValue(null);
	mockGetUserByEmail.mockResolvedValue(VICTIM);
	githubEmails([]);
});
afterAll(() => {
	global.fetch = realFetch;
});

describe("linking a Google or OIDC sign-in to an existing account", () => {
	it.each(["google", "sso"])("refuses %s without email_verified", async (provider) => {
		for (const profile of [{ email: VICTIM.email }, { email: VICTIM.email, email_verified: false }, { email: VICTIM.email, email_verified: "false" }]) {
			expect(await signIn(provider, profile)).toBe("/login?error=EmailNotVerified");
		}
		expect(mockAccountCreate).not.toHaveBeenCalled();
	});

	it("refuses a verified claim for a different address", async () => {
		expect(await signIn("google", { email: "attacker@gmail.test", email_verified: true })).toBe("/login?error=EmailNotVerified");
		expect(mockAccountCreate).not.toHaveBeenCalled();
	});

	it("links when Google verified the address", async () => {
		expect(await signIn("google", { email: VICTIM.email, email_verified: true })).toBe(true);
		expect(mockAccountCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: VICTIM.id, provider: "google" }) });
	});
});

describe("linking a GitHub sign-in to an existing account", () => {
	it("refuses an address GitHub has not verified, or that is not the primary one", async () => {
		for (const emails of [
			[{ email: VICTIM.email, verified: false, primary: true }],
			[{ email: VICTIM.email, verified: true, primary: false }],
			[{ email: "other@victim.test", verified: true, primary: true }],
			"not a list",
		]) {
			githubEmails(emails);
			expect(await signIn("github", { email: VICTIM.email })).toBe("/login?error=EmailNotVerified");
		}
		githubEmails([{ email: VICTIM.email, verified: true, primary: true }], false);
		expect(await signIn("github", { email: VICTIM.email })).toBe("/login?error=EmailNotVerified");
		expect(mockAccountCreate).not.toHaveBeenCalled();
	});

	it("links when GitHub lists the address as verified and primary", async () => {
		githubEmails([{ email: "CEO@victim.test", verified: true, primary: true }]);
		expect(await signIn("github", { email: VICTIM.email })).toBe(true);
		expect(global.fetch).toHaveBeenCalledWith("https://api.github.com/user/emails", expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer gh-token" }) }));
		expect(mockAccountCreate).toHaveBeenCalled();
	});
});

describe("Base316 sign-in", () => {
	const base316 = () => {
		const provider = authOptions.providers.find((p: { id: string; options?: { id?: string } }) => (p.options?.id ?? p.id) === "base316");
		expect(provider).toBeDefined();
		return provider;
	};

	it("will not sign in as an existing account unless Base316 verified the email", async () => {
		mockResolveSession.mockResolvedValue({ id: "b316-user", email: VICTIM.email, emailVerified: false, name: null, image: null });
		expect(await base316().options.authorize({ code: "c" }, {})).toBeNull();
		expect(mockCreateFederatedUser).not.toHaveBeenCalled();
	});

	it("signs in as the existing account when Base316 verified the email, and records it", async () => {
		mockResolveSession.mockResolvedValue({ id: "b316-user", email: VICTIM.email, emailVerified: true, name: null, image: null });
		expect(await base316().options.authorize({ code: "c" }, {})).toMatchObject({ id: VICTIM.id });
		expect(mockUserUpdateMany).toHaveBeenCalledWith({ where: { id: VICTIM.id, emailVerified: null }, data: { emailVerified: expect.any(Date) } });
	});
});

describe("marking the email verified after a sign-in", () => {
	it("records a verified provider's sign-in, never a password or SAML one", async () => {
		await authOptions.events.signIn({ user: { id: "u1", email: VICTIM.email }, account: { provider: "github" } });
		expect(mockUserUpdateMany).toHaveBeenCalledWith({ where: { id: "u1", emailVerified: null }, data: { emailVerified: expect.any(Date) } });
		mockUserUpdateMany.mockClear();
		for (const provider of ["login", "saml", "base316"]) {
			await authOptions.events.signIn({ user: { id: "u1", email: VICTIM.email }, account: { provider } });
		}
		expect(mockUserUpdateMany).not.toHaveBeenCalled();
	});
});

describe("providerVerifiedEmail", () => {
	it("fails closed for a provider it does not know", async () => {
		expect(await providerVerifiedEmail("credentials", VICTIM.email, { email: VICTIM.email, email_verified: true }, undefined)).toBe(false);
	});

	it("asks GitHub nothing without an access token", async () => {
		const fetchImpl = jest.fn();
		expect(await githubEmailVerified(undefined, VICTIM.email, fetchImpl as never)).toBe(false);
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});
