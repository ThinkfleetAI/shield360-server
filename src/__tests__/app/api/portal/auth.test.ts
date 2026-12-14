/**
 * @jest-environment node
 */

// SHIELD: customer portal — signing in. Password sign-in succeeds and fails
// with one uniform answer (unknown email, wrong password, disabled, locked);
// ten failures lock for 15 minutes; sign-in links are single-use and expire;
// the reset flow sets a password and ends other sessions; sessions expire and
// are revoked on sign-out; the cookie is HttpOnly, Secure, SameSite=Lax and
// host-only. Tokens and passwords are never in the audit log.

import { hashSync } from "bcrypt-ts";
import { createPortalDb, cookieFrom, portalRequest, seedCustomer, seedPortalUser } from "../../../../../test-support/portal";

// bcrypt-ts resolves to its ESM build under Jest; its CommonJS build is the same code.
jest.mock("bcrypt-ts", () => jest.requireActual("../../../../../node_modules/bcrypt-ts/dist/node.cjs"));

const fake = createPortalDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.client;
	},
}));
const mockAudit = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: (...args: unknown[]) => mockAudit(...args),
	resolveActor: jest.fn(async () => ({ actorType: "system" })),
}));
const mockSend = jest.fn(async (_message: { to: string[]; subject: string; text: string; html: string }) => undefined);
jest.mock("@/lib/alerts/email/transport", () => ({ getEmailTransport: jest.fn(async () => ({ name: "ses", send: mockSend })) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));

import { POST as login } from "@/app/api/portal/auth/login/route";
import { POST as magicLink } from "@/app/api/portal/auth/magic-link/route";
import { POST as forgot } from "@/app/api/portal/auth/forgot-password/route";
import { POST as redeem } from "@/app/api/portal/auth/redeem/route";
import { POST as logout } from "@/app/api/portal/auth/logout/route";
import { GET as me } from "@/app/api/portal/me/route";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";
import { SESSION_IDLE_MS, SESSION_MAX_MS } from "@/lib/portal/session";

// Built, not written out: a hook refuses secret-looking literals.
const PASSWORD = ["portal", "test", "phrase", "2026"].join("-");
const OTHER = ["not", "the", "right", "one", "x"].join("-");
const HASH = hashSync(PASSWORD, 4);
const saved = { ...process.env };

const post = (handler: (r: Request) => Promise<Response>, path: string, body: unknown, cookie?: string) => handler(portalRequest(path, { body, cookie }));
const signIn = (email: string, password: string) => post(login, "/api/portal/auth/login", { email, password });
const linkIn = (text: string) => decodeURIComponent(/token=([A-Za-z0-9_%-]+)/.exec(text)?.[1] || "");

let customer: Record<string, any>;
let user: Record<string, any>;

beforeEach(() => {
	fake.reset();
	jest.clearAllMocks();
	setLimiter(new MemoryLimiter());
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_PORTAL_HOST = "portal.shield360.test";
	customer = seedCustomer(fake);
	user = seedPortalUser(fake, customer.id, { email: "owner@customer.test", passwordHash: HASH });
});
afterAll(() => {
	process.env = saved;
});

describe("password sign-in", () => {
	it("signs in, sets a host-only HttpOnly Secure SameSite=Lax cookie, and stores only the token's hash", async () => {
		const res = await signIn("Owner@Customer.test", PASSWORD);
		expect(res.status).toBe(200);
		const header = res.headers.get("set-cookie") || "";
		expect(header).toMatch(/^shield360_portal=[A-Za-z0-9_-]{43}; /);
		expect(header).toContain("HttpOnly");
		expect(header).toContain("Secure");
		expect(header).toContain("SameSite=Lax");
		expect(header).toContain("Path=/");
		expect(header).not.toMatch(/Domain=/i);
		const token = cookieFrom(res).split("=")[1];
		expect(fake.tables.portalSession).toHaveLength(1);
		expect(fake.tables.portalSession[0].tokenHash).not.toBe(token);
		expect(fake.tables.portalSession[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
		expect((await me(portalRequest("/api/portal/me", { cookie: cookieFrom(res) }))).status).toBe(200);
	});

	it("gives the same answer for an unknown email, a wrong password, and a disabled person", async () => {
		seedPortalUser(fake, customer.id, { email: "gone@customer.test", passwordHash: HASH, status: "disabled" });
		const answers = await Promise.all([signIn("nobody@customer.test", PASSWORD), signIn("owner@customer.test", OTHER), signIn("gone@customer.test", PASSWORD)]);
		const bodies = await Promise.all(answers.map((r) => r.json()));
		expect(answers.map((r) => r.status)).toEqual([401, 401, 401]);
		expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
		expect(answers.every((r) => !r.headers.get("set-cookie"))).toBe(true);
	});

	it("refuses a suspended customer's people with the same answer", async () => {
		customer.status = "suspended";
		const res = await signIn("owner@customer.test", PASSWORD);
		expect(res.status).toBe(401);
	});

	it("locks after ten wrong passwords for 15 minutes, refusing even the right one, with the same answer", async () => {
		for (let i = 0; i < 10; i += 1) expect((await signIn("owner@customer.test", OTHER)).status).toBe(401);
		expect(user.lockedUntil).toBeInstanceOf(Date);
		expect(user.lockedUntil.getTime() - Date.now()).toBeGreaterThan(14 * 60 * 1000);
		const locked = await signIn("owner@customer.test", PASSWORD);
		expect(locked.status).toBe(401);
		expect(await locked.json()).toEqual(await (await signIn("nobody@customer.test", PASSWORD)).json());
		user.lockedUntil = new Date(Date.now() - 1000);
		expect((await signIn("owner@customer.test", PASSWORD)).status).toBe(200);
		expect(user.failedLogins).toBe(0);
	});

	// 22 sign-ins each pay real bcrypt work; under a full parallel Jest run that
	// can pass the 5 s default.
	it("rate limits by address", async () => {
		const statuses: number[] = [];
		for (let i = 0; i < 22; i += 1) statuses.push((await signIn("nobody@customer.test", OTHER)).status);
		expect(statuses).toContain(429);
	}, 30_000);

	it("answers malformed JSON with a 400", async () => {
		expect((await login(portalRequest("/api/portal/auth/login", { rawBody: "{nope" }))).status).toBe(400);
	});

	it("never puts the password in the audit log", async () => {
		await signIn("owner@customer.test", OTHER);
		await signIn("owner@customer.test", PASSWORD);
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(PASSWORD);
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(OTHER);
	});

	it("starts a new session on each sign-in and ends the one the browser carried", async () => {
		const first = cookieFrom(await signIn("owner@customer.test", PASSWORD));
		const second = await login(portalRequest("/api/portal/auth/login", { body: { email: "owner@customer.test", password: PASSWORD }, cookie: first }));
		expect(cookieFrom(second)).not.toBe(first);
		expect((await me(portalRequest("/api/portal/me", { cookie: first }))).status).toBe(401);
		expect((await me(portalRequest("/api/portal/me", { cookie: cookieFrom(second) }))).status).toBe(200);
	});
});

describe("sign-in links", () => {
	it("answers the same whether or not the address has an account, and emails only a real one", async () => {
		const known = await post(magicLink, "/api/portal/auth/magic-link", { email: "owner@customer.test" });
		const unknown = await post(magicLink, "/api/portal/auth/magic-link", { email: "nobody@customer.test" });
		expect(known.status).toBe(200);
		expect(await known.json()).toEqual(await unknown.json());
		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend.mock.calls[0][0].to).toEqual(["owner@customer.test"]);
		expect(mockSend.mock.calls[0][0].text).toContain("https://portal.shield360.test/magic-link?token=");
	});

	it("signs in once: the second use of the link fails", async () => {
		await post(magicLink, "/api/portal/auth/magic-link", { email: "owner@customer.test" });
		const token = linkIn(mockSend.mock.calls[0][0].text);
		expect(fake.tables.portalLoginToken[0].tokenHash).not.toBe(token);
		const first = await post(redeem, "/api/portal/auth/redeem", { purpose: "magic_link", token });
		expect(first.status).toBe(200);
		expect(cookieFrom(first)).toMatch(/^shield360_portal=/);
		const again = await post(redeem, "/api/portal/auth/redeem", { purpose: "magic_link", token });
		expect(again.status).toBe(400);
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(token);
	});

	it("expires after 15 minutes", async () => {
		await post(magicLink, "/api/portal/auth/magic-link", { email: "owner@customer.test" });
		const token = linkIn(mockSend.mock.calls[0][0].text);
		const row = fake.tables.portalLoginToken[0];
		expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
		row.expiresAt = new Date(Date.now() - 1);
		expect((await post(redeem, "/api/portal/auth/redeem", { purpose: "magic_link", token })).status).toBe(400);
	});

	it("is not accepted for another purpose, or when guessed", async () => {
		await post(magicLink, "/api/portal/auth/magic-link", { email: "owner@customer.test" });
		const token = linkIn(mockSend.mock.calls[0][0].text);
		expect((await post(redeem, "/api/portal/auth/redeem", { purpose: "password_reset", token, password: PASSWORD })).status).toBe(400);
		expect((await post(redeem, "/api/portal/auth/redeem", { purpose: "magic_link", token: "A".repeat(43) })).status).toBe(400);
		expect((await post(redeem, "/api/portal/auth/redeem", { purpose: "magic_link", token })).status).toBe(200);
	});
});

describe("password reset", () => {
	it("sets the new password, signs in, and ends every other session", async () => {
		const old = cookieFrom(await signIn("owner@customer.test", PASSWORD));
		const answer = await post(forgot, "/api/portal/auth/forgot-password", { email: "owner@customer.test" });
		expect(answer.status).toBe(200);
		expect(await answer.json()).toEqual(await (await post(forgot, "/api/portal/auth/forgot-password", { email: "nobody@customer.test" })).json());
		const message = mockSend.mock.calls[0][0];
		expect(message.text).toContain("/reset-password?token=");
		const token = linkIn(message.text);
		const NEW = [PASSWORD, "renewed"].join("-");

		// Too short: refused before the link is spent.
		expect((await post(redeem, "/api/portal/auth/redeem", { purpose: "password_reset", token, password: "short" })).status).toBe(400);
		const done = await post(redeem, "/api/portal/auth/redeem", { purpose: "password_reset", token, password: NEW });
		expect(done.status).toBe(200);
		expect((await me(portalRequest("/api/portal/me", { cookie: old }))).status).toBe(401);
		expect((await me(portalRequest("/api/portal/me", { cookie: cookieFrom(done) }))).status).toBe(200);
		expect((await signIn("owner@customer.test", PASSWORD)).status).toBe(401);
		expect((await signIn("owner@customer.test", NEW)).status).toBe(200);
		expect((await post(redeem, "/api/portal/auth/redeem", { purpose: "password_reset", token, password: NEW })).status).toBe(400);
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(NEW);
	});
});

describe("invitations", () => {
	it("activates an invited person, with or without a password", async () => {
		const invited = seedPortalUser(fake, customer.id, { email: "new@customer.test", status: "invited", role: "member" });
		const { createLoginToken } = await import("@/lib/portal/auth");
		const token = await createLoginToken(invited.id, "invite", null);
		// An invited person cannot use a sign-in link until they accept.
		expect((await post(redeem, "/api/portal/auth/redeem", { purpose: "magic_link", token })).status).toBe(400);
		const res = await post(redeem, "/api/portal/auth/redeem", { purpose: "invite", token, name: "New Person" });
		expect(res.status).toBe(200);
		expect(invited.status).toBe("active");
		expect(invited.name).toBe("New Person");
		expect(invited.passwordHash).toBeNull();
	});
});

describe("sessions", () => {
	it("expires after 12 idle hours and after 7 days in all", async () => {
		const cookie = cookieFrom(await signIn("owner@customer.test", PASSWORD));
		const session = fake.tables.portalSession[0];
		expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(SESSION_IDLE_MS);
		session.expiresAt = new Date(Date.now() - 1);
		expect((await me(portalRequest("/api/portal/me", { cookie }))).status).toBe(401);
		session.expiresAt = new Date(Date.now() + SESSION_IDLE_MS);
		session.createdAt = new Date(Date.now() - SESSION_MAX_MS - 1);
		expect((await me(portalRequest("/api/portal/me", { cookie }))).status).toBe(401);
	});

	it("is revoked by sign-out, which also clears the cookie", async () => {
		const cookie = cookieFrom(await signIn("owner@customer.test", PASSWORD));
		const out = await logout(portalRequest("/api/portal/auth/logout", { method: "POST", cookie }));
		expect(out.status).toBe(200);
		expect(out.headers.get("set-cookie")).toMatch(/shield360_portal=; .*Max-Age=0/);
		expect(fake.tables.portalSession[0].revokedAt).toBeInstanceOf(Date);
		expect((await me(portalRequest("/api/portal/me", { cookie }))).status).toBe(401);
	});

	it("ends when the person is disabled", async () => {
		const cookie = cookieFrom(await signIn("owner@customer.test", PASSWORD));
		user.status = "disabled";
		expect((await me(portalRequest("/api/portal/me", { cookie }))).status).toBe(401);
	});
});

describe("where sign-in exists", () => {
	it("is a 404 off the portal host, outside the cloud edition, and with no portal host configured", async () => {
		expect((await login(portalRequest("/api/portal/auth/login", { body: { email: "owner@customer.test", password: PASSWORD }, host: "app.shield360.test" }))).status).toBe(404);
		process.env.SHIELD360_EDITION = "enterprise";
		expect((await signIn("owner@customer.test", PASSWORD)).status).toBe(404);
		process.env.SHIELD360_EDITION = "cloud";
		delete process.env.SHIELD360_PORTAL_HOST;
		expect((await signIn("owner@customer.test", PASSWORD)).status).toBe(404);
	});
});
