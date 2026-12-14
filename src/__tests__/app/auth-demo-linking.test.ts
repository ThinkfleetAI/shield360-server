/** @jest-environment node */
// SHIELD: demo — a provider account is never linked to the shared demo user,
// whose email is public: signing in with Google, GitHub or SSO as that email
// would otherwise become a way into the demo user (app/auth.ts signIn).
const mockAccountCreate = jest.fn();
const mockAccountFind = jest.fn();
jest.mock("@prisma/client", () => ({
	PrismaClient: jest.fn(() => ({
		account: { create: (...a: unknown[]) => mockAccountCreate(...a), findFirst: (...a: unknown[]) => mockAccountFind(...a) },
	})),
}));
jest.mock("@next-auth/prisma-adapter", () => ({ PrismaAdapter: () => ({}) }));
const mockGetUserByEmail = jest.fn();
jest.mock("@/lib/user", () => ({
	createNewUser: jest.fn(),
	createFederatedUser: jest.fn(),
	getUserByEmail: (...a: unknown[]) => mockGetUserByEmail(...a),
	updateUser: jest.fn(),
	doesPasswordMatches: jest.fn(),
	getUserById: jest.fn(),
}));
jest.mock("@/lib/registration", () => ({ mayCreateFederatedAccount: jest.fn(async () => true), REGISTRATION_CLOSED: "closed" }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { organisationUser: { findFirst: async () => null } } }));

const DEMO_USER = "demouser_northwind01";
process.env.SHIELD360_EDITION = "cloud";
process.env.SHIELD360_DEMO_ORGANISATION_ID = "demoorg_northwind01";
process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;

const { authOptions } = require("@/app/auth");

// The provider verified the address (lib/federated-email.ts): Google and SSO
// by claim, GitHub through /user/emails.
const signIn = (provider: string) =>
	authOptions.callbacks.signIn({
		user: { id: "provider-sub", email: "visitor@demo.shield360.invalid" },
		account: { provider, type: "oauth", providerAccountId: "attacker-1", access_token: "gh-token" },
		profile: { email: "visitor@demo.shield360.invalid", email_verified: true },
	});

const realFetch = global.fetch;
beforeEach(() => {
	jest.clearAllMocks();
	mockAccountFind.mockResolvedValue(null);
	global.fetch = jest.fn(async () => ({
		ok: true,
		json: async () => [{ email: "visitor@demo.shield360.invalid", verified: true, primary: true }],
	})) as never;
});
afterAll(() => {
	global.fetch = realFetch;
});

describe("linking a provider account by email", () => {
	it("refuses the shared demo user and links nothing", async () => {
		mockGetUserByEmail.mockResolvedValue({ id: DEMO_USER, email: "visitor@demo.shield360.invalid", name: "Demo Visitor", image: null });
		for (const provider of ["github", "google"]) {
			expect(await signIn(provider)).toBe(false);
		}
		expect(mockAccountCreate).not.toHaveBeenCalled();
	});

	it("still links an ordinary existing user", async () => {
		mockGetUserByEmail.mockResolvedValue({ id: "real-user-1", email: "visitor@demo.shield360.invalid", name: "R", image: "i" });
		expect(await signIn("github")).toBe(true);
		expect(mockAccountCreate).toHaveBeenCalled();
	});
});

// SHIELD: demo — a session from "Try the demo" ends once the demo is turned
// off or moved to other ids, instead of carrying on as a writable admin.
describe("demo session tokens", () => {
	const { getUserById } = require("@/lib/user");

	beforeEach(() => {
		getUserById.mockResolvedValue({ id: DEMO_USER, hasCompletedOnboarding: true });
		process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;
	});
	afterAll(() => {
		process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;
	});

	it("marks a token issued by the demo sign-in", async () => {
		const token = await authOptions.callbacks.jwt({ token: {}, user: { id: DEMO_USER }, account: { provider: "demo", type: "credentials" } });
		expect(token).toMatchObject({ id: DEMO_USER, demo: true });
	});

	it("keeps the session while the demo is on", async () => {
		const token = await authOptions.callbacks.jwt({ token: { id: DEMO_USER, demo: true } });
		expect(token).toMatchObject({ id: DEMO_USER, demo: true });
	});

	it("ends the session when the demo is turned off", async () => {
		delete process.env.SHIELD360_DEMO_USER_ID;
		expect(await authOptions.callbacks.jwt({ token: { id: DEMO_USER, demo: true } })).toBeNull();
	});

	it("ends the session when the demo moves to another user", async () => {
		process.env.SHIELD360_DEMO_USER_ID = "demouser_contoso0001";
		expect(await authOptions.callbacks.jwt({ token: { id: DEMO_USER, demo: true } })).toBeNull();
	});

	it("leaves other sessions alone", async () => {
		delete process.env.SHIELD360_DEMO_USER_ID;
		getUserById.mockResolvedValue({ id: "real-user-1", hasCompletedOnboarding: true });
		const token = await authOptions.callbacks.jwt({ token: { id: "real-user-1" } });
		expect(token).toMatchObject({ id: "real-user-1" });
	});
});

// SHIELD: demo — the demo's colleague accounts (scripts/demo/lib/colleagues.js)
// are synthetic members of the demo organisation; no provider signs anybody
// in as one, whether or not the demo is enabled.
describe("demo colleague accounts", () => {
	const COLLEAGUE = "demo_colleague_007";
	const colleague = { id: COLLEAGUE, email: "maya.pendry@northwind-demo.example", name: "Maya Pendry", image: null };

	it("are never linked to a provider account, with the demo on or off", async () => {
		mockGetUserByEmail.mockResolvedValue(colleague);
		for (const provider of ["github", "google", "base316"]) expect(await signIn(provider)).toBe(false);
		// SSO refuses with a sign-in error page rather than false; it never admits.
		expect(await signIn("sso")).not.toBe(true);
		delete process.env.SHIELD360_DEMO_USER_ID;
		expect(await signIn("github")).toBe(false);
		process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;
		expect(mockAccountCreate).not.toHaveBeenCalled();
	});

	it("are refused by the email and password form even if a password matched", async () => {
		const { doesPasswordMatches } = require("@/lib/user");
		doesPasswordMatches.mockResolvedValue(true);
		mockGetUserByEmail.mockResolvedValue({ ...colleague, password: "hash" });
		// The form exists only where no provider is connected: outside the cloud edition.
		const edition = process.env.SHIELD360_EDITION;
		process.env.SHIELD360_EDITION = "self-hosted";
		let options: any;
		jest.isolateModules(() => {
			options = require("@/app/auth").authOptions;
		});
		process.env.SHIELD360_EDITION = edition;
		const login = options.providers.find((p: { id: string; options?: { id?: string } }) => (p.options?.id ?? p.id) === "login");
		expect(login).toBeDefined();
		expect(await login.options.authorize({ email: colleague.email, password: "x" }, {})).toBeNull();
	});

	it("never get or keep a session token", async () => {
		expect(await authOptions.callbacks.jwt({ token: {}, user: { id: COLLEAGUE }, account: { provider: "github", type: "oauth" } })).toBeNull();
		expect(await authOptions.callbacks.jwt({ token: { id: COLLEAGUE } })).toBeNull();
		expect(await authOptions.callbacks.signIn({ user: { id: COLLEAGUE, email: colleague.email }, account: { provider: "demo", type: "credentials" }, profile: {} })).toBe(false);
	});
});
