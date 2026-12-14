/**
 * @jest-environment node
 *
 * SHIELD: agent passports' API. Asking for a passport needs the agent's own
 * token (401 without), well-formed JSON and input (400), stays within the
 * agent's rate (429), and answers 201 with the passport, 202 when it needs
 * approval, or 403 with the reason code. The receiver's routes need no
 * account, answer about one key or passport only, and are rate limited per
 * caller.
 */
import { generateKeyPairSync } from "crypto";
import { createFakeDb } from "../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
const KEY = (() => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return { keyId: "kid_passport_routes", publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
})();
jest.mock("@/lib/platform/ai-code/attestation", () => ({ getAttestationKey: jest.fn(async () => KEY) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
jest.mock("@/lib/platform/agent-authorization/principal", () => ({ resolveAgentPrincipal: jest.fn() }));

import * as Issue from "@/app/api/agent-passports/route";
import * as Keys from "@/app/api/agent-passports/keys/route";
import * as Verify from "@/app/api/agent-passports/verify/route";
import { resolveAgentPrincipal } from "@/lib/platform/agent-authorization/principal";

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

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const any = (route: unknown) => route as any;
const send = (method: string, path: string, body?: string, headers: Record<string, string> = {}) =>
	new Request(`http://localhost${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body === undefined ? {} : { body }) });
const ask = (body: unknown, headers: Record<string, string> = { "X-Shield360-Environment": "production" }) =>
	any(Issue.POST)(send("POST", "/api/agent-passports", typeof body === "string" ? body : JSON.stringify(body), headers));
const verify = (body: unknown) => any(Verify.POST)(send("POST", "/api/agent-passports/verify", typeof body === "string" ? body : JSON.stringify(body)));
const AGENT = { id: "ag_a", name: "field-bot", tenantId: "cfg_a", via: "agent_token" };

const ENV = { ...process.env };
beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...ENV, NEXTAUTH_URL: "https://app.shield360.test", SHIELD360_AGENT_PASSPORT_SECRET: "routes-secret" };
	mockConsume.mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 });
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" });
	t("organisation").push({ id: "org_a", name: "Northwind" });
	t("user").push({ id: "user_person", email: "dana@northwind.example" });
	t("organisationUser").push({ organisationId: "org_a", userId: "user_person", role: "analyst", roleId: null });
	t("agentIdentity").push({ id: "ag_a", name: "field-bot", databaseConfigId: "cfg_a", revokedAt: null });
	const now = new Date();
	t("agentAuthorizationProfile").push({ agentId: "ag_a", databaseConfigId: "cfg_a", ownerUserId: "owner", purpose: "Books jobs.", riskTier: "low", models: [], destinations: ["api.servflo.ai"], dailySpendUsd: null, monthlySpendUsd: null, environments: ["*"], requireKnownDelegator: false, elevationAllowed: false, reviewIntervalDays: 90, lastReviewedAt: null, killedAt: null, killedByUserId: null, killReason: "", createdAt: now, updatedAt: now });
	t("attestationKey").push({ databaseConfigId: "cfg_a", keyId: KEY.keyId, publicKeyPem: KEY.publicKeyPem });
	mocked(resolveAgentPrincipal).mockResolvedValue(AGENT);
});
afterAll(() => {
	process.env = ENV;
});

describe("POST /api/agent-passports", () => {
	it("needs the agent's token", async () => {
		mocked(resolveAgentPrincipal).mockResolvedValue(null);
		const res = await ask({ audience: "api.servflo.ai" });
		expect(res.status).toBe(401);
		expect((await res.json()).code).toBe("agent_token_invalid");
		expect(fake.table("agentPassport")).toEqual([]);
	});

	it("is a 400 for malformed JSON or a bad audience, scopes or person", async () => {
		expect((await ask("{bad")).status).toBe(400);
		expect((await ask("[]")).status).toBe(400);
		expect((await ask({})).status).toBe(400);
		expect((await ask({ audience: "http://api.servflo.ai" })).status).toBe(400);
		expect((await ask({ audience: "api.servflo.ai", scopes: ["bad scope"] })).status).toBe(400);
		expect((await ask({ audience: "api.servflo.ai", scopes: Array.from({ length: 33 }, (_, i) => `s${i}`) })).status).toBe(400);
		expect((await ask({ audience: "api.servflo.ai", onBehalfOf: "dana@northwind.example" })).status).toBe(400);
		expect(fake.table("agentAuthorizationDecision")).toEqual([]);
	});

	it("is a 429 past the agent's rate, before anything is decided", async () => {
		mockConsume.mockResolvedValueOnce({ allowed: false, remaining: 0, resetMs: 30_000 });
		const res = await ask({ audience: "api.servflo.ai" });
		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("30");
		expect(mockConsume.mock.calls[0][0]).toBe("agent-passports:issue:ag_a");
		expect(fake.table("agentAuthorizationDecision")).toEqual([]);
	});

	it("issues 201 with the passport, and 403 with the reason when denied", async () => {
		const ok = await ask({ audience: "api.servflo.ai", scopes: ["jobs.read"], onBehalfOf: "user_person" });
		expect(ok.status).toBe(201);
		const body = await ok.json();
		expect(Object.keys(body).sort()).toEqual(["decisionId", "expiresAt", "passport", "passportId"]);
		expect(body.passport.split(".")).toHaveLength(3);
		const claims = JSON.parse(Buffer.from(body.passport.split(".")[1], "base64url").toString("utf8"));
		expect(claims.iss).toBe("https://app.shield360.test");
		expect(JSON.stringify(claims)).not.toContain("user_person");
		expect(JSON.stringify(claims)).not.toContain("dana@");

		const denied = await ask({ audience: "api.elsewhere.example" });
		expect(denied.status).toBe(403);
		expect(await denied.json()).toMatchObject({ code: "destination_not_approved" });
		fake.table("agentAuthorizationProfile")[0].killedAt = new Date();
		expect(await (await ask({ audience: "api.servflo.ai" })).json()).toMatchObject({ code: "kill_switch" });
	});

	it("answers 202 when the destination needs approval", async () => {
		fake.table("agentAuthorizationProfile")[0].elevationAllowed = true;
		const res = await ask({ audience: "api.elsewhere.example" });
		expect(res.status).toBe(202);
		expect(await res.json()).toMatchObject({ code: "needs_approval", reason: "destination_not_approved" });
	});
});

describe("the receiver's routes", () => {
	it("publishes one key by its id, never a list", async () => {
		expect((await any(Keys.GET)(send("GET", "/api/agent-passports/keys"))).status).toBe(400);
		expect((await any(Keys.GET)(send("GET", "/api/agent-passports/keys?kid=../x"))).status).toBe(400);
		const missing = await any(Keys.GET)(send("GET", "/api/agent-passports/keys?kid=nope"));
		expect(missing.status).toBe(404);
		expect((await missing.json()).keys).toEqual([]);
		const res = await any(Keys.GET)(send("GET", `/api/agent-passports/keys?kid=${KEY.keyId}`));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ keys: [expect.objectContaining({ kty: "OKP", crv: "Ed25519", kid: KEY.keyId, alg: "EdDSA" })] });
	});

	it("verifies one passport: 400 when malformed, { valid, reason? } otherwise", async () => {
		expect((await verify("{bad")).status).toBe(400);
		expect((await verify({})).status).toBe(400);
		expect((await verify({ passport: "x.y.z" })).status).toBe(400);
		const { passport } = await (await ask({ audience: "api.servflo.ai" })).json();
		const good = await verify({ passport, audience: "api.servflo.ai" });
		expect(good.status).toBe(200);
		expect(await good.json()).toEqual({ valid: true });
		expect(await (await verify({ passport, audience: "api.servflo.ai" })).json()).toEqual({ valid: true });
		expect(await (await verify({ passport, audience: "api.demo.ai" })).json()).toEqual({ valid: false, reason: "wrong_audience" });
		fake.table("agentAuthorizationProfile")[0].killedAt = new Date();
		expect(await (await verify({ passport, audience: "api.servflo.ai" })).json()).toEqual({ valid: false, reason: "revoked" });
	});

	it("rate limits keys and verify per caller", async () => {
		mockConsume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 1_000 });
		const headers = { "x-forwarded-for": "203.0.113.9" };
		expect((await any(Keys.GET)(send("GET", `/api/agent-passports/keys?kid=${KEY.keyId}`, undefined, headers))).status).toBe(429);
		expect((await any(Verify.POST)(send("POST", "/api/agent-passports/verify", JSON.stringify({ passport: "a.b.c", audience: "api.servflo.ai" }), headers))).status).toBe(429);
		for (const [key] of mockConsume.mock.calls) expect(key).toMatch(/^agent-passports:(keys|verify):/);
	});
});
