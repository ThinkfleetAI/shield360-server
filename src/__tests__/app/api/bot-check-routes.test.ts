/**
 * @jest-environment node
 *
 * SHIELD: Shield360 Bot Check — the public routes and the console's.
 *
 * Challenge, solve, verify, replay (including a race), expiry, wrong host,
 * bad secret, another site's token, malformed input, each verdict, and the
 * console's permission and environment checks; a platform's tenant scope and
 * the siteverify limits. A real proof of work runs on every test, at a low
 * cost; only the database is faked.
 */
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";

type Row = Record<string, any>;
const db = {
	sites: [] as Row[],
	events: [] as Row[],
	deny: [] as string[],
	failWrites: false,
};
const uniqueViolation = () => {
	const { Prisma } = jest.requireActual("@prisma/client");
	return new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });
};
const matches = (row: Row, where: Row) =>
	Object.entries(where).every(([key, want]) => {
		if (want && typeof want === "object" && !Array.isArray(want) && !(want instanceof Date)) return "gte" in want ? row[key] >= (want as Row).gte : (want as Row).in ? (want as Row).in.includes(row[key]) : true;
		return row[key] === want;
	});
const pick = (row: Row, select?: Row) => (select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])) : row);
const fakeDb = {
	botCheckSite: {
		findUnique: async ({ where, select }: Row) => {
			const row = db.sites.find((site) => matches(site, where));
			return row ? pick(row, select) : null;
		},
		findFirst: async ({ where, select }: Row) => {
			const row = db.sites.find((site) => matches(site, where));
			return row ? pick(row, select) : null;
		},
		findMany: async ({ where, select }: Row) => db.sites.filter((site) => matches(site, where)).map((row) => pick(row, select)),
		create: async ({ data, select }: Row) => {
			const row = { id: `site${String(db.sites.length).padStart(21, "0")}`, createdAt: new Date(), secretRotatedAt: null, ...data };
			db.sites.push(row);
			return pick(row, select);
		},
		update: async ({ where, data, select }: Row) => {
			const row = db.sites.find((site) => site.id === where.id)!;
			Object.assign(row, data);
			return pick(row, select);
		},
		delete: async ({ where }: Row) => {
			db.sites = db.sites.filter((site) => site.id !== where.id);
		},
	},
	botCheckEvent: {
		create: async ({ data }: Row) => {
			if (db.failWrites) throw new Error("database down");
			// Written in one step, as the unique index does: no await between the check and the insert.
			if (data.tokenHash && db.events.some((event) => event.tokenHash === data.tokenHash)) throw uniqueViolation();
			if (data.passportId && db.events.some((event) => event.siteId === data.siteId && event.passportId === data.passportId)) throw uniqueViolation();
			db.events.push({ id: `event${db.events.length}`, createdAt: new Date(), ...data });
			return data;
		},
		count: async ({ where }: Row) => db.events.filter((event) => matches(event, where)).length,
		findMany: async ({ where, select }: Row) => db.events.filter((event) => matches(event, where)).map((row) => pick(row, select)),
		groupBy: async () => [],
	},
	edgeSettings: { findUnique: async () => ({ waf: { access: { allow: [], deny: db.deny } } }) },
	databaseConfig: { findUnique: async ({ where }: Row) => ({ projectId: `project_${where.id}`, project: { organisationId: where.id === "cfg_other_org" ? "org_b" : "org_a" } }) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fakeDb;
	},
}));

const passports = { result: { valid: false } as Row };
jest.mock("@/lib/platform/agent-authorization/passports/verify", () => ({ verifyPassportOnline: jest.fn(async () => passports.result) }));
const inbound = { policy: { operators: [] as string[], minAssurance: "none" } };
jest.mock("@/lib/platform/inbound-agents/policy", () => ({ getInboundPolicy: jest.fn(async () => ({ policy: inbound.policy })) }));
const session = { token: null as Row | null };
jest.mock("next-auth/jwt", () => ({ getToken: jest.fn(async () => session.token) }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({ ...jest.requireActual("@/lib/audit/record"), resolveActor: jest.fn(async () => ({})), writeAuditEvent: jest.fn(async () => undefined), organisationOfConfig: jest.fn(async () => "org_a") }));
const tenant = { id: "cfg_a" };
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, tenant.id]) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: the plan's Bot Check allowances (SaaS only) — open unless a test says otherwise.
const mockBilling: { charge: { allowed: true } | { allowed: false; retryAfter: number }; refusal: (() => Response) | null; allowance: unknown } = { charge: { allowed: true }, refusal: null, allowance: null };
jest.mock("@/lib/billing/bot-check", () => ({
	...jest.requireActual("@/lib/billing/bot-check"),
	chargeBotCheckVerification: jest.fn(async () => mockBilling.charge),
	refuseExtraBotCheckSite: jest.fn(async () => (mockBilling.refusal ? mockBilling.refusal() : null)),
	botCheckAllowance: jest.fn(async () => mockBilling.allowance),
}));

import * as Challenge from "@/app/api/bot-check/challenge/route";
import * as Siteverify from "@/app/api/bot-check/siteverify/route";
import * as Sites from "@/app/api/bot-check/sites/route";
import * as Site from "@/app/api/bot-check/sites/[id]/route";
import * as Rotate from "@/app/api/bot-check/sites/[id]/rotate/route";
import * as Events from "@/app/api/bot-check/sites/[id]/events/route";
import { hostAllowed, normaliseEntry, requestHost } from "@/lib/platform/bot-check/hostnames";
import { hashSecret, newPublicKey, newSecret } from "@/lib/platform/bot-check/keys";
import { addressListed, automationUserAgent } from "@/lib/platform/bot-check/signals";
import { BOT_CHECK_LIMITS } from "@/lib/platform/bot-check/types";
import { siteverify } from "@/lib/platform/bot-check/verify";
import { clearVerifyLocks } from "@/lib/platform/bot-check/verify-limits";
import { setMailRecordLookupForTests } from "@/lib/email-reputation";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";

const HOST = "www.example.com";
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";
const PASSPORT_PARTS = (claims: Row) => [{ alg: "EdDSA", typ: "shield360-agent+jwt", kid: "key1" }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"));
const passport = (claims: Row = {}) => `${PASSPORT_PARTS({ jti: "pass-1", agent: { name: "Booking agent" }, operator: { id: "org_acme", domain: "acme.com" }, ...claims }).join(".")}.c2ln`;

function addSite(patch: Row = {}) {
	const secret = newSecret();
	const site = { id: `site${String(db.sites.length).padStart(21, "0")}`, databaseConfigId: "cfg_a", name: "Shop", publicKey: newPublicKey(), secretHash: hashSecret(secret), secretHint: secret.slice(-4), hostnames: [HOST], mode: "observe", allowSandboxed: false, highVolume: false, createdAt: new Date(), secretRotatedAt: null, ...patch };
	db.sites.push(site);
	return { site, secret };
}

function challengeRequest(sitekey: string, headers: Record<string, string> = {}, scope?: string) {
	const query = scope === undefined ? "" : `&scope=${encodeURIComponent(scope)}`;
	return new Request(`https://app.shield360.test/api/bot-check/challenge?sitekey=${encodeURIComponent(sitekey)}${query}`, {
		headers: { origin: `https://${HOST}`, "user-agent": BROWSER, "x-forwarded-for": "203.0.113.9", ...headers },
	});
}

async function getChallenge(sitekey: string, headers?: Record<string, string>, scope?: string) {
	const res = await Challenge.GET(challengeRequest(sitekey, headers, scope));
	expect(res.status).toBe(200);
	return res.json();
}

async function solvedToken(challenge: Row, client: Row | null = { automation: false }) {
	const solution = await solveChallenge({ challenge: challenge as any, deriveKey });
	return Buffer.from(JSON.stringify({ challenge, solution, ...(client ? { client } : {}) })).toString("base64url");
}

async function token(sitekey: string, headers?: Record<string, string>, client?: Row | null, scope?: string) {
	return solvedToken(await getChallenge(sitekey, headers, scope), client);
}
const scopedToken = (sitekey: string, scope: string, headers?: Record<string, string>) => token(sitekey, headers, undefined, scope);

const post = (body: BodyInit, type = "application/json", address = "198.51.100.1") =>
	new Request("https://app.shield360.test/api/bot-check/siteverify", { method: "POST", headers: { "content-type": type, "x-forwarded-for": address }, body });
const verify = async (body: Row, address?: string) => {
	const res = await Siteverify.POST(post(JSON.stringify(body), "application/json", address));
	return { status: res.status, body: await res.json(), retryAfter: res.headers.get("retry-after") };
};

beforeAll(() => {
	process.env.SHIELD360_BOT_CHECK_POW_COST = "1";
});
afterAll(() => {
	delete process.env.SHIELD360_BOT_CHECK_POW_COST;
});
beforeEach(() => {
	db.sites = [];
	db.events = [];
	db.deny = [];
	db.failWrites = false;
	passports.result = { valid: false };
	inbound.policy = { operators: [], minAssurance: "none" };
	session.token = null;
	tenant.id = "cfg_a";
	setLimiter(new MemoryLimiter());
	clearVerifyLocks();
	jest.useRealTimers();
});

describe("challenge", () => {
	it("answers a listed host with a signed, expiring proof of work, open to any origin", async () => {
		const { site } = addSite();
		const res = await Challenge.GET(challengeRequest(site.publicKey));
		const body = await res.json();
		expect(res.status).toBe(200);
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(body.signature).toMatch(/^[0-9a-f]{64}$/);
		expect(body.parameters.algorithm).toBe("PBKDF2/SHA-256");
		expect(body.parameters.data).toMatchObject({ sk: site.publicKey, h: HOST });
		expect(body.parameters.expiresAt * 1000 - Date.now()).toBeLessThanOrEqual(BOT_CHECK_LIMITS.challengeSeconds * 1000);
	});

	it("allows the passport header in a preflight", () => {
		const res = Challenge.OPTIONS();
		expect(res.status).toBe(204);
		expect(res.headers.get("access-control-allow-headers")).toContain("Shield360-Agent");
	});

	it("refuses a malformed key, an unknown key and a host not on the list", async () => {
		const { site } = addSite();
		expect((await Challenge.GET(challengeRequest("nope"))).status).toBe(400);
		expect((await Challenge.GET(challengeRequest(newPublicKey()))).status).toBe(404);
		expect((await Challenge.GET(challengeRequest(site.publicKey, { origin: "https://evil.example.net" }))).status).toBe(403);
		expect((await Challenge.GET(challengeRequest(site.publicKey, { origin: "null" }))).status).toBe(403);
	});

	it("refuses every host when the list is empty", async () => {
		const { site } = addSite({ hostnames: [] });
		expect((await Challenge.GET(challengeRequest(site.publicKey))).status).toBe(403);
	});

	it("refuses a sandboxed page unless the site opts in, and then marks the host unproven", async () => {
		const closed = addSite();
		const sandbox = { origin: "null" };
		const claim = (key: string, host: string) => new Request(`https://app.shield360.test/api/bot-check/challenge?sitekey=${key}&hostname=${host}`, { headers: { ...sandbox, "user-agent": BROWSER } });
		expect((await Challenge.GET(claim(closed.site.publicKey, HOST))).status).toBe(403);

		const open = addSite({ allowSandboxed: true });
		expect((await Challenge.GET(claim(open.site.publicKey, "evil.example.net"))).status).toBe(403);
		expect((await Challenge.GET(challengeRequest(open.site.publicKey, sandbox))).status).toBe(403);

		const res = await Challenge.GET(claim(open.site.publicKey, HOST));
		expect(res.status).toBe(200);
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
		expect(res.headers.get("access-control-allow-credentials")).toBeNull();
		const answer = await verify({ secret: open.secret, response: await solvedToken(await res.json()) });
		expect(answer.body).toMatchObject({ success: true, verdict: "human", hostname: HOST });
		expect(db.events[0].signals).toEqual(["unproven_host"]);
	});

	it("believes the browser over a claim: a real Origin cannot name another host", async () => {
		const { site } = addSite({ allowSandboxed: true });
		const req = new Request(`https://app.shield360.test/api/bot-check/challenge?sitekey=${site.publicKey}&hostname=${HOST}`, { headers: { origin: "https://evil.example.net" } });
		expect((await Challenge.GET(req)).status).toBe(403);
	});

	it("keeps the longest possible token within 2048 characters", async () => {
		const longest = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
		const { site, secret } = addSite({ hostnames: [longest] });
		passports.result = { valid: true };
		const response = await token(
			site.publicKey,
			{
				origin: `https://${longest}`,
				"shield360-agent": passport({ jti: "6f1d3c1e-8a7b-4c2d-9e0f-123456789abc", agent: { name: "\u{1F916}".repeat(200) } }),
				"user-agent": "curl/8.0",
			},
			{ automation: true },
			"s".repeat(BOT_CHECK_LIMITS.scope)
		);
		expect(response.length).toBeLessThanOrEqual(2048);
		expect((await verify({ secret, response })).body.verdict).toBe("verified_agent");
	});

	it("limits one address", async () => {
		const { site } = addSite();
		setLimiter({ consume: async () => ({ allowed: false, remaining: 0, resetMs: 5000 }) });
		const res = await Challenge.GET(challengeRequest(site.publicKey));
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("5");
	});
});

describe("siteverify", () => {
	it("passes a solved challenge once, with the contract's shape, and records it without the address", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey);
		const first = await verify({ secret, response });
		expect(first.status).toBe(200);
		expect(first.body).toEqual({ success: true, "error-codes": [], challenge_ts: expect.any(String), hostname: HOST, verdict: "human", agent: null });
		expect(new Date(first.body.challenge_ts).getTime()).not.toBeNaN();
		expect(db.events).toHaveLength(1);
		expect(JSON.stringify(db.events[0])).not.toContain("203.0.113.9");
		expect(db.events[0].visitorHash).toMatch(/^[0-9a-f]{24}$/);
	});

	it("accepts form-encoded and multipart bodies", async () => {
		const { site, secret } = addSite();
		const form = await Siteverify.POST(post(new URLSearchParams({ secret, response: await token(site.publicKey) }).toString(), "application/x-www-form-urlencoded"));
		expect((await form.json()).success).toBe(true);
		const data = new FormData();
		data.append("secret", secret);
		data.append("response", await token(site.publicKey));
		const multipartRequest = new Request("https://app.shield360.test/api/bot-check/siteverify", { method: "POST", body: data });
		expect((await (await Siteverify.POST(multipartRequest)).json()).success).toBe(true);
	});

	it("refuses a replay", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey);
		expect((await verify({ secret, response })).body.success).toBe(true);
		const again = await verify({ secret, response });
		expect(again.body).toMatchObject({ success: false, "error-codes": ["timeout-or-duplicate"] });
	});

	it("lets exactly one of two racing checks through", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey);
		const results = await Promise.all([verify({ secret, response }), verify({ secret, response }), verify({ secret, response })]);
		expect(results.filter((r) => r.body.success)).toHaveLength(1);
	});

	it("refuses an expired token", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey);
		jest.useFakeTimers({ now: Date.now() + (BOT_CHECK_LIMITS.challengeSeconds + 1) * 1000, doNotFake: ["nextTick", "setImmediate", "setTimeout", "performance"] });
		expect((await verify({ secret, response })).body).toMatchObject({ success: false, "error-codes": ["timeout-or-duplicate"] });
	});

	it("refuses a host taken off the list after the challenge", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey);
		db.sites[0].hostnames = ["other.example.com"];
		expect((await verify({ secret, response })).body).toMatchObject({ success: false, "error-codes": ["hostname-not-allowed"], hostname: HOST });
	});

	it("refuses a missing or wrong secret, without recording anything", async () => {
		const { site } = addSite();
		const response = await token(site.publicKey);
		expect((await verify({ response })).body["error-codes"]).toEqual(["missing-input-secret"]);
		expect((await verify({ secret: "wrong", response })).body["error-codes"]).toEqual(["invalid-input-secret"]);
		expect((await verify({ secret: newSecret(), response })).body["error-codes"]).toEqual(["invalid-input-secret"]);
		expect((await verify({ secret: 12345, response })).body["error-codes"]).toEqual(["invalid-input-secret"]);
		expect(db.events).toHaveLength(0);
	});

	it("refuses another site's token, and a tampered one", async () => {
		const a = addSite();
		const b = addSite();
		const response = await token(a.site.publicKey);
		expect((await verify({ secret: b.secret, response })).body["error-codes"]).toEqual(["invalid-input-response"]);

		const challenge = await getChallenge(a.site.publicKey);
		challenge.parameters.data.h = "evil.example.net";
		expect((await verify({ secret: a.secret, response: await solvedToken(challenge) })).body["error-codes"]).toEqual(["invalid-input-response"]);

		const easier = await getChallenge(a.site.publicKey);
		const solved = JSON.parse(Buffer.from(await solvedToken(easier), "base64url").toString());
		solved.solution.derivedKey = "ff".repeat(32);
		expect((await verify({ secret: a.secret, response: Buffer.from(JSON.stringify(solved)).toString("base64url") })).body["error-codes"]).toEqual(["invalid-input-response"]);
	});

	it.each([
		["missing", undefined, "missing-input-response"],
		["empty", "", "missing-input-response"],
		["not a string", 7, "invalid-input-response"],
		["not base64url", "!!!", "invalid-input-response"],
		["not JSON", Buffer.from("hello").toString("base64url"), "invalid-input-response"],
		["the wrong shape", Buffer.from(JSON.stringify({ challenge: 1 })).toString("base64url"), "invalid-input-response"],
		["too long", "a".repeat(BOT_CHECK_LIMITS.responseChars + 1), "invalid-input-response"],
	])("refuses a response that is %s", async (_name, response, code) => {
		const { secret } = addSite();
		expect((await verify({ secret, response })).body).toMatchObject({ success: false, "error-codes": [code], verdict: "unknown", agent: null, challenge_ts: "", hostname: "" });
	});

	it("answers 400 for a body it cannot read", async () => {
		for (const body of ["{not json", "[]", "null"]) {
			const res = await Siteverify.POST(post(body));
			expect(res.status).toBe(400);
			expect(await res.json()).toMatchObject({ success: false, "error-codes": ["bad-request"] });
		}
		expect((await Siteverify.POST(post(JSON.stringify({ padding: "a".repeat(BOT_CHECK_LIMITS.bodyBytes) })))).status).toBe(400);
	});

	it("fails closed when the check cannot be recorded", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey);
		db.failWrites = true;
		const answer = await verify({ secret, response });
		expect(answer.status).toBe(500);
		expect(answer.body).toMatchObject({ success: false, "error-codes": ["internal-error"] });
	});

	it("rate limits callers", async () => {
		setLimiter({ consume: async () => ({ allowed: false, remaining: 0, resetMs: 1000 }) });
		const answer = await verify({ secret: "x", response: "y" });
		expect(answer.status).toBe(429);
		expect(answer.body).toMatchObject({ success: false, "error-codes": ["internal-error"] });
	});
});

describe("verdicts", () => {
	it("verified_agent: a passport at the challenge, checked for this host", async () => {
		const { site, secret } = addSite();
		passports.result = { valid: true };
		const { verifyPassportOnline } = jest.requireMock("@/lib/platform/agent-authorization/passports/verify");
		const response = await token(site.publicKey, { "shield360-agent": passport(), "user-agent": "python-requests/2.31" });
		expect(verifyPassportOnline).toHaveBeenLastCalledWith(expect.any(String), HOST);
		expect((await verify({ secret, response })).body).toMatchObject({ success: true, verdict: "verified_agent", agent: "Booking agent" });
	});

	it("verified_agent: a passport the site passes to siteverify", async () => {
		const { site, secret } = addSite();
		passports.result = { valid: true };
		const response = await token(site.publicKey, undefined, null);
		expect((await verify({ secret, response, agent_passport: passport() })).body).toMatchObject({ verdict: "verified_agent", agent: "Booking agent" });
	});

	it("accepts each passport once per site", async () => {
		const { site, secret } = addSite();
		passports.result = { valid: true };
		expect((await verify({ secret, response: await token(site.publicKey, { "shield360-agent": passport() }) })).body.success).toBe(true);
		expect((await verify({ secret, response: await token(site.publicKey, { "shield360-agent": passport() }) })).body["error-codes"]).toEqual(["timeout-or-duplicate"]);
	});

	it("likely_bot: an invalid passport; never verified_agent", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey, { "shield360-agent": "forged.pass.port" });
		expect((await verify({ secret, response })).body).toMatchObject({ verdict: "likely_bot", agent: null });
		expect(db.events[0].signals).toContain("invalid_passport");
	});

	it("likely_bot: an agent the inbound policy does not accept", async () => {
		const { site, secret } = addSite();
		passports.result = { valid: true };
		inbound.policy = { operators: ["other.com"], minAssurance: "none" };
		expect((await verify({ secret, response: await token(site.publicKey, { "shield360-agent": passport() }) })).body.verdict).toBe("likely_bot");
		inbound.policy = { operators: [], minAssurance: "delegated" };
		passports.result = { valid: true, assurance: "named" };
		expect((await verify({ secret, response: await token(site.publicKey, { "shield360-agent": passport({ jti: "pass-2" }) }) })).body.verdict).toBe("likely_bot");
		inbound.policy = { operators: ["acme.com"], minAssurance: "named" };
		expect((await verify({ secret, response: await token(site.publicKey, { "shield360-agent": passport({ jti: "pass-3" }) }) })).body.verdict).toBe("verified_agent");
	});

	it("likely_bot: an automation User-Agent", async () => {
		const { site, secret } = addSite();
		expect((await verify({ secret, response: await token(site.publicKey, { "user-agent": "curl/8.0" }) })).body.verdict).toBe("likely_bot");
	});

	it("likely_bot: an address on the environment's deny list", async () => {
		const { site, secret } = addSite();
		db.deny = ["203.0.113.0/24"];
		expect((await verify({ secret, response: await token(site.publicKey) })).body.verdict).toBe("likely_bot");
		db.deny = ["192.0.2.7"];
		const response = await token(site.publicKey);
		db.deny = ["192.0.2.7"];
		expect((await verify({ secret, response, remoteip: "192.0.2.7" })).body.verdict).toBe("likely_bot");
	});

	it("likely_bot: too many challenges from one address", async () => {
		const { site, secret } = addSite();
		for (let i = 0; i < BOT_CHECK_LIMITS.sitePerMinute; i++) await getChallenge(site.publicKey);
		expect((await verify({ secret, response: await token(site.publicKey) })).body.verdict).toBe("likely_bot");
		expect(db.events[0].signals).toContain("high_rate");
	});

	it("likely_bot: repeated failures from one visitor", async () => {
		const { site, secret } = addSite();
		const challenge = await getChallenge(site.publicKey);
		const visitor = challenge.parameters.data.v;
		for (let i = 0; i < BOT_CHECK_LIMITS.failures; i++) await fakeDb.botCheckEvent.create({ data: { siteId: site.id, visitorHash: visitor, success: false } });
		expect((await verify({ secret, response: await solvedToken(challenge) })).body.verdict).toBe("likely_bot");
	});

	it("likely_bot: the widget reports automation; advisory, but it counts", async () => {
		const { site, secret } = addSite();
		expect((await verify({ secret, response: await token(site.publicKey, undefined, { automation: true }) })).body.verdict).toBe("likely_bot");
	});

	it("enforce fails a likely bot, observe does not, and both report the verdict", async () => {
		const observe = addSite();
		const enforce = addSite({ mode: "enforce" });
		const ua = { "user-agent": "curl/8.0" };
		expect((await verify({ secret: observe.secret, response: await token(observe.site.publicKey, ua) })).body).toMatchObject({ success: true, verdict: "likely_bot" });
		expect((await verify({ secret: enforce.secret, response: await token(enforce.site.publicKey, ua) })).body).toMatchObject({ success: false, "error-codes": ["bot-detected"], verdict: "likely_bot" });
	});

	it("signed_in: a live session reached the challenge; no account is named", async () => {
		const { site, secret } = addSite();
		session.token = { id: "user_1", email: "person@example.com" };
		const response = await token(site.publicKey, { cookie: "next-auth.session-token=x" });
		expect((await verify({ secret, response })).body).toMatchObject({ verdict: "signed_in", agent: null });
		expect(JSON.stringify(db.events[0])).not.toContain("person@example.com");
		expect(Buffer.from(response, "base64url").toString()).not.toContain("user_1");
	});

	it("signed_in needs a real session: a cookie alone is not one", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey, { cookie: "next-auth.session-token=forged" });
		expect((await verify({ secret, response })).body.verdict).toBe("human");
	});

	it("unknown: the work was done without the widget", async () => {
		const { site, secret } = addSite();
		expect((await verify({ secret, response: await token(site.publicKey, undefined, null) })).body).toMatchObject({ success: true, verdict: "unknown" });
	});

	it("notes a changed address without counting it against the visitor", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey);
		expect((await verify({ secret, response, remoteip: "198.51.100.77" })).body.verdict).toBe("human");
		expect(db.events[0].signals).toEqual(["address_changed"]);
	});

	it("does not trust an unsigned signal list", async () => {
		const { site, secret } = addSite();
		const challenge = await getChallenge(site.publicKey, { "user-agent": "curl/8.0" });
		challenge.parameters.data.s = "";
		expect((await siteverify({ secret, response: await solvedToken(challenge) })).body["error-codes"]).toEqual(["invalid-input-response"]);
	});
});

describe("scope", () => {
	it("binds the scope into the signed challenge and answers it from siteverify", async () => {
		const { site, secret } = addSite();
		const challenge = await getChallenge(site.publicKey, undefined, "env_1a2b");
		expect(challenge.parameters.data.sc).toBe("env_1a2b");
		const answer = await verify({ secret, response: await solvedToken(challenge) });
		expect(answer.body).toEqual({ success: true, "error-codes": [], challenge_ts: expect.any(String), hostname: HOST, verdict: "human", agent: null, scope: "env_1a2b" });
		expect(db.events[0].scope).toBe("env_1a2b");
	});

	it("refuses a token whose scope was swapped after the challenge", async () => {
		const { site, secret } = addSite();
		const challenge = await getChallenge(site.publicKey, undefined, "tenant_a");
		challenge.parameters.data.sc = "tenant_b";
		expect((await verify({ secret, response: await solvedToken(challenge) })).body).toMatchObject({ success: false, "error-codes": ["invalid-input-response"] });

		const added = await getChallenge(site.publicKey);
		added.parameters.data.sc = "tenant_b";
		expect((await verify({ secret, response: await solvedToken(added) })).body["error-codes"]).toEqual(["invalid-input-response"]);

		const dropped = await getChallenge(site.publicKey, undefined, "tenant_a");
		delete dropped.parameters.data.sc;
		expect((await verify({ secret, response: await solvedToken(dropped) })).body["error-codes"]).toEqual(["invalid-input-response"]);
	});

	it("refuses another tenant's token when the caller names the scope it expects, and does not spend it", async () => {
		const { site, secret } = addSite();
		const response = await scopedToken(site.publicKey, "tenant_a");
		expect((await verify({ secret, response, scope: "tenant_b" })).body).toMatchObject({ success: false, "error-codes": ["invalid-input-response"] });
		expect(db.events[0]).toMatchObject({ success: false, scope: "tenant_b" });
		expect((await verify({ secret, response: await token(site.publicKey), scope: "tenant_b" })).body["error-codes"]).toEqual(["invalid-input-response"]);
		expect((await verify({ secret, response, scope: "tenant_a" })).body).toMatchObject({ success: true, scope: "tenant_a" });
	});

	it("answers 400 for a malformed scope at the challenge and at siteverify", async () => {
		const { site, secret } = addSite();
		for (const bad of ["a b", "-lead", ".lead", "a/b", "a:b", "<x>", "é", "x".repeat(BOT_CHECK_LIMITS.scope + 1)]) {
			const res = await Challenge.GET(challengeRequest(site.publicKey, {}, bad));
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: "invalid-scope" });
		}
		expect((await Challenge.GET(challengeRequest(site.publicKey, {}, "x".repeat(BOT_CHECK_LIMITS.scope)))).status).toBe(200);
		const response = await scopedToken(site.publicKey, "tenant_a");
		for (const bad of ["a b", 7, { a: 1 }]) {
			const answer = await verify({ secret, response, scope: bad });
			expect(answer.status).toBe(400);
			expect(answer.body["error-codes"]).toEqual(["bad-request"]);
		}
		expect((await verify({ secret, response })).body.success).toBe(true);
	});

	it("counts high_rate per scope: one tenant's busy office does not mark another tenant's visitors", async () => {
		const { site, secret } = addSite();
		for (let i = 0; i < BOT_CHECK_LIMITS.sitePerMinute; i++) await getChallenge(site.publicKey, undefined, "tenant_a");
		expect((await verify({ secret, response: await scopedToken(site.publicKey, "tenant_b") })).body.verdict).toBe("human");
		expect((await verify({ secret, response: await token(site.publicKey) })).body.verdict).toBe("human");
		expect((await verify({ secret, response: await scopedToken(site.publicKey, "tenant_a") })).body.verdict).toBe("likely_bot");
		expect(db.events[2].signals).toContain("high_rate");
	});

	it("counts repeated_failures per scope, and across the whole site without one, as before", async () => {
		const { site, secret } = addSite();
		const a = await getChallenge(site.publicKey, undefined, "tenant_a");
		const visitor = a.parameters.data.v;
		for (let i = 0; i < BOT_CHECK_LIMITS.failures; i++) await fakeDb.botCheckEvent.create({ data: { siteId: site.id, visitorHash: visitor, success: false, scope: "tenant_a" } });
		expect((await verify({ secret, response: await scopedToken(site.publicKey, "tenant_b") })).body.verdict).toBe("human");
		expect((await verify({ secret, response: await solvedToken(a) })).body.verdict).toBe("likely_bot");
		expect((await verify({ secret, response: await token(site.publicKey) })).body.verdict).toBe("likely_bot");
	});

	it("leaves a check without a scope exactly as it was", async () => {
		const { site, secret } = addSite();
		const challenge = await getChallenge(site.publicKey);
		expect(challenge.parameters.data).not.toHaveProperty("sc");
		const empty = await getChallenge(site.publicKey, undefined, "");
		expect(empty.parameters.data).not.toHaveProperty("sc");
		const answer = await verify({ secret, response: await solvedToken(challenge) });
		expect(answer.body).toEqual({ success: true, "error-codes": [], challenge_ts: expect.any(String), hostname: HOST, verdict: "human", agent: null });
		expect(db.events[0].scope).toBeNull();
		for (let i = 0; i < BOT_CHECK_LIMITS.sitePerMinute; i++) await getChallenge(site.publicKey);
		expect((await verify({ secret, response: await token(site.publicKey) })).body.verdict).toBe("likely_bot");
	});
});

describe("email reputation", () => {
	afterEach(() => setMailRecordLookupForTests(null));

	it("answers flags for the email the caller sends, without changing the verdict or keeping the address", async () => {
		setMailRecordLookupForTests(async (domain) => (domain === "nomx.example.org" ? "none" : "found"));
		const { site, secret } = addSite();
		const disposable = await verify({ secret, response: await token(site.publicKey), email: "sectest.probe@mailinator.com" });
		expect(disposable.body).toMatchObject({ success: true, verdict: "human" });
		expect(disposable.body.email).toEqual({ domain: "mailinator.com", invalid: false, disposable: true, no_mx: false, free_provider: false, dns_unavailable: false });
		expect(JSON.stringify(db.events)).not.toContain("mailinator");

		expect((await verify({ secret, response: await token(site.publicKey), email: "a@nomx.example.org" })).body.email).toMatchObject({ no_mx: true, disposable: false });
		expect((await verify({ secret, response: await token(site.publicKey), email: "j.o.h.n@gmail.com" })).body.email).toMatchObject({ free_provider: true, disposable: false, no_mx: false });
		expect((await verify({ secret, response: await token(site.publicKey), email: "a@[127.0.0.1]" })).body.email).toMatchObject({ invalid: true, domain: null });
		expect((await verify({ secret, response: await token(site.publicKey), email: "x".repeat(400) + "@acme.org" })).body.email).toMatchObject({ invalid: true });
	});

	it("omits it without an email, and answers 400 for one that is not a string", async () => {
		const { site, secret } = addSite();
		expect((await verify({ secret, response: await token(site.publicKey), email: "" })).body).not.toHaveProperty("email");
		expect((await verify({ secret, response: await token(site.publicKey), email: 42 })).status).toBe(400);
	});

	it("never judges an email on a check that failed", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey);
		await verify({ secret, response });
		const replay = await verify({ secret, response, email: "probe@mailinator.com" });
		expect(replay.body).toMatchObject({ success: false });
		expect(replay.body).not.toHaveProperty("email");
	});
});

describe("siteverify limits", () => {
	const limits = BOT_CHECK_LIMITS as unknown as Record<string, number>;
	const saved = { ...limits };
	beforeEach(() => {
		limits.verifyPerSitePerMinute = 3;
		limits.verifyHighVolumePerSitePerMinute = 5;
		limits.verifyUnauthenticatedPerMinute = 4;
	});
	afterEach(() => Object.assign(limits, saved));

	it("limits a site by its secret, from whatever address, and leaves other sites alone", async () => {
		const a = addSite();
		const b = addSite();
		for (const address of ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) expect((await verify({ secret: a.secret, response: await token(a.site.publicKey) }, address)).body.success).toBe(true);
		const over = await verify({ secret: a.secret, response: await token(a.site.publicKey) }, "198.51.100.4");
		expect(over.status).toBe(429);
		expect(over.body).toMatchObject({ success: false, "error-codes": ["internal-error"] });
		expect(Number(over.retryAfter)).toBeGreaterThan(0);
		expect((await verify({ secret: b.secret, response: await token(b.site.publicKey) }, "198.51.100.4")).body.success).toBe(true);
	});

	it("gives a high-volume site the higher ceiling", async () => {
		const { site, secret } = addSite({ highVolume: true });
		for (let i = 0; i < 5; i++) expect((await verify({ secret, response: await token(site.publicKey) })).status).toBe(200);
		expect((await verify({ secret, response: await token(site.publicKey) })).status).toBe(429);
	});

	it("refuses past the plan's monthly ceiling with 429, like the per-minute limits", async () => {
		const { site, secret } = addSite();
		mockBilling.charge = { allowed: false, retryAfter: 3_600 };
		try {
			const over = await verify({ secret, response: await token(site.publicKey) });
			expect(over.status).toBe(429);
			expect(over.body).toMatchObject({ success: false, "error-codes": ["internal-error"] });
			expect(Number(over.retryAfter)).toBe(3_600);
		} finally {
			mockBilling.charge = { allowed: true };
		}
		expect((await verify({ secret, response: await token(site.publicKey) })).body.success).toBe(true);
	});

	it("does not hold a platform's one egress address to the per-address limit", async () => {
		const { site, secret } = addSite({ highVolume: true });
		for (let i = 0; i < 5; i++) expect((await verify({ secret, response: await scopedToken(site.publicKey, `tenant_${i}`) }, "192.0.2.10")).body.success).toBe(true);
	});

	it("still limits calls that prove nothing per address, and then refuses that address before looking up any secret", async () => {
		const { site, secret } = addSite();
		const response = await token(site.publicKey);
		const lookup = jest.spyOn(fakeDb.botCheckSite, "findUnique");
		expect((await verify({ secret: newSecret(), response })).body["error-codes"]).toEqual(["invalid-input-secret"]);
		expect((await verify({ response })).body["error-codes"]).toEqual(["missing-input-secret"]);
		expect((await verify({ secret: "wrong", response })).body["error-codes"]).toEqual(["invalid-input-secret"]);
		expect((await Siteverify.POST(post("{not json"))).status).toBe(400);
		const over = await verify({ secret: newSecret(), response });
		expect(over.status).toBe(429);
		expect(over.body["error-codes"]).toEqual(["internal-error"]);

		lookup.mockClear();
		expect((await verify({ secret, response })).status).toBe(429);
		expect((await Siteverify.POST(post("{not json"))).status).toBe(429);
		expect(lookup).not.toHaveBeenCalled();
		lookup.mockRestore();

		expect((await verify({ secret, response }, "198.51.100.200")).body.success).toBe(true);
	});

	it("never charges a site's own failed tokens to its address", async () => {
		limits.verifyPerSitePerMinute = 100;
		const { site, secret } = addSite();
		for (let i = 0; i < 6; i++) expect((await verify({ secret, response: "!!!" })).body["error-codes"]).toEqual(["invalid-input-response"]);
		expect((await verify({ secret })).body["error-codes"]).toEqual(["missing-input-response"]);
		expect((await verify({ secret, response: await token(site.publicKey) })).body.success).toBe(true);
	});
});

describe("helpers", () => {
	it("matches host names exactly, or by an explicit wildcard", () => {
		expect(hostAllowed("www.example.com", ["www.example.com"])).toBe(true);
		expect(hostAllowed("example.com", ["www.example.com"])).toBe(false);
		expect(hostAllowed("a.example.com", ["*.example.com"])).toBe(true);
		expect(hostAllowed("example.com", ["*.example.com"])).toBe(false);
		expect(hostAllowed("evilexample.com", ["*.example.com"])).toBe(false);
		expect(normaliseEntry("*.com")).toBeNull();
		expect(normaliseEntry("https://example.com")).toBeNull();
		expect(normaliseEntry("Example.COM")).toBe("example.com");
		expect(normaliseEntry("localhost")).toBe("localhost");
	});

	it("reads the page's host from Origin, then Referer", () => {
		expect(requestHost(new Headers({ origin: "https://a.example.com:8443" }))).toBe("a.example.com");
		expect(requestHost(new Headers({ referer: "https://b.example.com/form" }))).toBe("b.example.com");
		expect(requestHost(new Headers())).toBeNull();
	});

	it("knows automation user agents and address ranges", () => {
		expect(automationUserAgent(null)).toBe(true);
		expect(automationUserAgent("Mozilla/5.0 HeadlessChrome/120.0")).toBe(true);
		expect(automationUserAgent(BROWSER)).toBe(false);
		expect(addressListed("203.0.113.9", ["203.0.113.0/24"])).toBe(true);
		expect(addressListed("203.0.114.9", ["203.0.113.0/24"])).toBe(false);
		expect(addressListed("2001:db8::1", ["2001:db8::/32"])).toBe(true);
	});
});

describe("console", () => {
	const READ = "api_key.read";
	const CREATE = "api_key.create";
	const DELETE = "api_key.delete";
	const as = (permissions: string[], organisationId = "org_a") =>
		(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "user_a", organisationId, roleKey: "custom", permissions: new Set(permissions) });
	const req = (path: string, method = "GET", body?: unknown, raw = false) =>
		new Request(`https://app.shield360.test${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : raw ? (body as string) : JSON.stringify(body) });
	const ctx = (id: string) => ({ params: { id } });
	const site = { name: "Shop", hostnames: ["WWW.example.com", "*.example.org"] };

	beforeEach(() => as([READ, CREATE, DELETE]));

	it("refuses a site past the plan's count and shows the plan's allowance", async () => {
		mockBilling.refusal = () => Response.json({ err: "plan", code: "bot_check_limit" }, { status: 402 });
		mockBilling.allowance = { sites: { used: 10, limit: 10 }, checks: null };
		try {
			const refused = await (Sites.POST as any)(req("/api/bot-check/sites", "POST", site), {});
			expect(refused.status).toBe(402);
			expect((await refused.json()).code).toBe("bot_check_limit");
			expect(db.sites).toHaveLength(0);
			expect((await (await (Sites.GET as any)(req("/api/bot-check/sites"), {})).json()).allowance).toEqual({ sites: { used: 10, limit: 10 }, checks: null });
		} finally {
			mockBilling.refusal = null;
			mockBilling.allowance = null;
		}
		expect((await (Sites.POST as any)(req("/api/bot-check/sites", "POST", site), {})).status).toBe(201);
	});

	it("refuses a signed-out caller and each permission it needs", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(null);
		expect((await (Sites.GET as any)(req("/api/bot-check/sites"), {})).status).toBe(401);
		as([]);
		const { site: row } = addSite();
		expect((await (Sites.GET as any)(req("/api/bot-check/sites"), {})).status).toBe(403);
		expect((await (Events.GET as any)(req(`/api/bot-check/sites/${row.id}/events`), ctx(row.id))).status).toBe(403);
		as([READ]);
		expect((await (Sites.POST as any)(req("/api/bot-check/sites", "POST", site), {})).status).toBe(403);
		expect((await (Site.PUT as any)(req(`/api/bot-check/sites/${row.id}`, "PUT", site), ctx(row.id))).status).toBe(403);
		expect((await (Rotate.POST as any)(req(`/api/bot-check/sites/${row.id}/rotate`, "POST"), ctx(row.id))).status).toBe(403);
		expect((await (Site.DELETE as any)(req(`/api/bot-check/sites/${row.id}`, "DELETE"), ctx(row.id))).status).toBe(403);
		expect(db.sites).toHaveLength(1);
	});

	it("creates a site, shows the secret once, stores only its hash and audits it without the secret", async () => {
		const res = await (Sites.POST as any)(req("/api/bot-check/sites", "POST", site), {});
		expect(res.status).toBe(201);
		const { data } = await res.json();
		expect(data.secret).toMatch(/^s360ck_sec_/);
		expect(data.site.publicKey).toMatch(/^s360ck_pub_/);
		expect(data.site.hostnames).toEqual(["*.example.org", "www.example.com"]);
		expect(data.site).not.toHaveProperty("secretHash");
		expect(data.site).toMatchObject({ mode: "enforce", allowSandboxed: false, highVolume: false });
		expect(JSON.stringify(db.sites)).not.toContain(data.secret);
		expect(db.sites[0]).toMatchObject({ databaseConfigId: "cfg_a", secretHash: hashSecret(data.secret) });
		expect(writeAuditEvent).toHaveBeenCalled();
		expect(JSON.stringify((writeAuditEvent as jest.Mock).mock.calls)).not.toContain(data.secret);

		const list = await (await (Sites.GET as any)(req("/api/bot-check/sites"), {})).json();
		expect(JSON.stringify(list)).not.toContain(data.secret);
		expect(JSON.stringify(list)).not.toContain(db.sites[0].secretHash);
	});

	it("refuses malformed input", async () => {
		expect((await (Sites.POST as any)(req("/api/bot-check/sites", "POST", "{nope", true), {})).status).toBe(400);
		for (const body of [[], { hostnames: ["a.com"] }, { name: "x" }, { name: "x", hostnames: [] }, { name: "x", hostnames: ["not a host"] }, { name: "x", hostnames: ["a.com"], mode: "block" }, { name: "x", hostnames: ["a.com"], allowSandboxed: "yes" }, { name: "x", hostnames: ["a.com"], highVolume: 1 }, { name: "a\nb", hostnames: ["a.com"] }]) {
			expect((await (Sites.POST as any)(req("/api/bot-check/sites", "POST", body), {})).status).toBe(400);
		}
		const { site: row } = addSite();
		expect((await (Site.PUT as any)(req(`/api/bot-check/sites/${row.id}`, "PUT", "{nope", true), ctx(row.id))).status).toBe(400);
		expect((await (Site.PUT as any)(req("/api/bot-check/sites/BAD", "PUT", site), ctx("../etc"))).status).toBe(404);
	});

	it("rotating replaces the secret at once", async () => {
		const { site: row, secret } = addSite();
		const response = await token(row.publicKey);
		const res = await (Rotate.POST as any)(req(`/api/bot-check/sites/${row.id}/rotate`, "POST"), ctx(row.id));
		const { data } = await res.json();
		expect((await verify({ secret, response })).body["error-codes"]).toEqual(["invalid-input-secret"]);
		expect((await verify({ secret: data.secret, response })).body.success).toBe(true);
	});

	it("shows a site's checks, filtered", async () => {
		const { site: row, secret } = addSite();
		await verify({ secret, response: await token(row.publicKey) });
		await verify({ secret, response: await token(row.publicKey, { "user-agent": "curl/8.0" }) });
		const all = await (await (Events.GET as any)(req(`/api/bot-check/sites/${row.id}/events`), ctx(row.id))).json();
		expect(all.data.summary).toEqual({ checks: 2, failed: 0, likelyBots: 1, agents: 0 });
		expect(all.data.events[0]).not.toHaveProperty("visitorHash");
		const bots = await (await (Events.GET as any)(req(`/api/bot-check/sites/${row.id}/events?verdict=likely_bot`), ctx(row.id))).json();
		expect(bots.data.events).toHaveLength(1);
		expect((await (Events.GET as any)(req(`/api/bot-check/sites/${row.id}/events?verdict=robot`), ctx(row.id))).status).toBe(400);
	});

	it("filters a site's checks by scope, summary included, and refuses a malformed scope", async () => {
		const { site: row, secret } = addSite();
		await verify({ secret, response: await scopedToken(row.publicKey, "tenant_a") });
		await verify({ secret, response: await scopedToken(row.publicKey, "tenant_b", { "user-agent": "curl/8.0" }) });
		await verify({ secret, response: await token(row.publicKey) });
		const all = await (await (Events.GET as any)(req(`/api/bot-check/sites/${row.id}/events`), ctx(row.id))).json();
		expect(all.data.summary.checks).toBe(3);
		expect(all.data.events.map((event: Row) => event.scope).sort()).toEqual([null, "tenant_a", "tenant_b"].sort());
		const b = await (await (Events.GET as any)(req(`/api/bot-check/sites/${row.id}/events?scope=tenant_b`), ctx(row.id))).json();
		expect(b.data.events).toHaveLength(1);
		expect(b.data.events[0]).toMatchObject({ scope: "tenant_b", verdict: "likely_bot" });
		expect(b.data.summary).toEqual({ checks: 1, failed: 0, likelyBots: 1, agents: 0 });
		for (const bad of ["a b", "-x", "a/b", "x".repeat(65)]) {
			expect((await (Events.GET as any)(req(`/api/bot-check/sites/${row.id}/events?scope=${encodeURIComponent(bad)}`), ctx(row.id))).status).toBe(400);
		}
	});

	it("saves the high-volume setting", async () => {
		const { site: row } = addSite();
		const res = await (Site.PUT as any)(req(`/api/bot-check/sites/${row.id}`, "PUT", { ...site, highVolume: true }), ctx(row.id));
		expect(res.status).toBe(200);
		expect((await res.json()).data.highVolume).toBe(true);
		expect(db.sites[0].highVolume).toBe(true);
	});

	it("treats another environment's site as not found, and another organization's environment as refused", async () => {
		const { site: other } = addSite({ databaseConfigId: "cfg_b" });
		for (const call of [
			() => (Site.PUT as any)(req(`/api/bot-check/sites/${other.id}`, "PUT", site), ctx(other.id)),
			() => (Rotate.POST as any)(req(`/api/bot-check/sites/${other.id}/rotate`, "POST"), ctx(other.id)),
			() => (Site.DELETE as any)(req(`/api/bot-check/sites/${other.id}`, "DELETE"), ctx(other.id)),
			() => (Events.GET as any)(req(`/api/bot-check/sites/${other.id}/events`), ctx(other.id)),
		]) {
			expect((await call()).status).toBe(404);
		}
		expect(db.sites[0].secretHint).toBe(other.secretHint);
		expect(await (await (Sites.GET as any)(req("/api/bot-check/sites"), {})).json()).toEqual({ data: [], allowance: null });
		tenant.id = "cfg_other_org";
		expect((await (Sites.GET as any)(req("/api/bot-check/sites"), {})).status).toBe(403);
	});

	it("deletes a site, and its keys stop working", async () => {
		const { site: row, secret } = addSite();
		const response = await token(row.publicKey);
		expect((await (Site.DELETE as any)(req(`/api/bot-check/sites/${row.id}`, "DELETE"), ctx(row.id))).status).toBe(200);
		expect((await verify({ secret, response })).body["error-codes"]).toEqual(["invalid-input-secret"]);
		expect((await Challenge.GET(challengeRequest(row.publicKey))).status).toBe(404);
	});
});
