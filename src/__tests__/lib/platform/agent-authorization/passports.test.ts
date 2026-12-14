/**
 * @jest-environment node
 *
 * SHIELD: agent passports — the claims, the signature and every verification
 * step with its reason code; the issuer decides the ask like any destination
 * (kill switch, run context, destination list, the person's own permission)
 * and logs it under "agent_passports"; the person appears only by a pairwise
 * id, never their user id or email; and the online check answers for the
 * agent's live state, the same way however often it is asked.
 */
import { createHash, createHmac, generateKeyPairSync } from "crypto";
import { createFakeDb } from "../../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
const newKey = (keyId: string) => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return { keyId, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
};
const KEY = newKey("kid_passport_1");
const OTHER_KEY = newKey("kid_passport_2");
jest.mock("@/lib/platform/ai-code/attestation", () => ({ getAttestationKey: jest.fn(async () => KEY) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));

import {
	actionOfScopes,
	audienceMatches,
	checkPassport,
	emailDomain,
	pairwiseId,
	pairwiseSecret,
	parseAudience,
	parseScopes,
	signPassport,
	type PassportClaims,
} from "@/lib/platform/agent-authorization/passports/claims";
import { issuePassport, parsePassportRequest, type PassportRequestInput } from "@/lib/platform/agent-authorization/passports/issue";
import { pruneIssuedPassports, publishedPassportKey, verifyPassportOnline } from "@/lib/platform/agent-authorization/passports/verify";
import { parseProof, signProof } from "@/lib/platform/agent-authorization/mandates/proof";
import { delegatorRef } from "@/lib/platform/agent-authorization/delegation";

const ISSUER = "https://app.shield360.test";
const NOW = new Date("2026-10-28T12:00:00.000Z");
const SECONDS = Math.floor(NOW.getTime() / 1000);
const AGENT = { id: "ag_a", name: "field-bot", tenantId: "cfg_a" };
const PERSON = { id: "user_person", email: "dana.lee@northwind.example" };

const claims = (patch: Partial<PassportClaims> = {}): PassportClaims => ({
	iss: ISSUER,
	sub: "agent:ag_a",
	aud: "api.servflo.ai",
	iat: SECONDS,
	exp: SECONDS + 300,
	jti: "8a7c2b1e-0000-4000-8000-000000000001",
	agent: { id: "ag_a", name: "field-bot", status: "enrolled", environment: null, risk: "medium", owner: { domain: "northwind.example" }, reviewedAt: null, enrolledAt: null },
	operator: { id: "org_a", name: "Northwind", domain: "northwind.example" },
	decision: { id: "dec_1", policyVersion: "abc123def456" },
	...patch,
});
const check = (token: unknown, patch: { audience?: string; now?: Date; issuers?: string[] } = {}) =>
	checkPassport(token, { issuers: patch.issuers ?? [ISSUER], audience: patch.audience ?? "api.servflo.ai", now: patch.now ?? NOW, keyFor: (kid) => (kid === KEY.keyId ? KEY.publicKeyPem : null) });
const input = (patch: Partial<{ audience: string; scopes: string[]; onBehalfOf: string }> = {}): PassportRequestInput => {
	const [err, parsed] = parsePassportRequest({ audience: "api.servflo.ai", ...patch });
	if (err || !parsed) throw new Error(err ?? "no input");
	return parsed;
};
const decode = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as PassportClaims;
const header = (token: string) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")) as Record<string, unknown>;

const ENV = { ...process.env };
beforeEach(() => {
	process.env = { ...ENV, NEXTAUTH_URL: `${ISSUER}/`, SHIELD360_AGENT_PASSPORT_SECRET: "test-pairwise-secret" };
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	t("organisation").push({ id: "org_a", name: "Northwind" });
	t("organisationSsoDomain").push({ organisationId: "org_a", domain: "pending.example", verifiedAt: null }, { organisationId: "org_a", domain: "northwind.example", verifiedAt: new Date("2026-01-01") });
	t("user").push(PERSON, { id: "user_viewer", email: "vic@northwind.example" }, { id: "user_owner", email: "olu.owner@northwind.example" });
	t("organisationUser").push({ organisationId: "org_a", userId: PERSON.id, role: "analyst", roleId: null }, { organisationId: "org_a", userId: "user_viewer", role: "viewer", roleId: null });
	t("agentIdentity").push({ id: "ag_a", name: "field-bot", databaseConfigId: "cfg_a", revokedAt: null });
	t("agentAuthorizationProfile").push({
		agentId: "ag_a",
		databaseConfigId: "cfg_a",
		ownerUserId: "user_owner",
		purpose: "Books field service jobs.",
		riskTier: "high",
		models: [],
		destinations: ["api.servflo.ai", "*.demo.ai"],
		dailySpendUsd: null,
		monthlySpendUsd: null,
		environments: ["production"],
		requireKnownDelegator: false,
		elevationAllowed: false,
		reviewIntervalDays: 90,
		lastReviewedAt: new Date("2026-09-30T09:00:00.000Z"),
		killedAt: null,
		killedByUserId: null,
		killReason: "",
		createdAt: new Date("2026-08-01T10:00:00.000Z"),
		updatedAt: NOW,
	});
	t("attestationKey").push({ databaseConfigId: "cfg_a", keyId: KEY.keyId, publicKeyPem: KEY.publicKeyPem });
});
afterAll(() => {
	process.env = ENV;
});

describe("the receiver and scopes an agent asks for", () => {
	it("takes a host name or an https origin, nothing else", () => {
		expect(parseAudience("API.ServFlo.ai")).toEqual({ aud: "api.servflo.ai", host: "api.servflo.ai", origin: false });
		expect(parseAudience("https://api.servflo.ai")).toEqual({ aud: "https://api.servflo.ai", host: "api.servflo.ai", origin: true });
		expect(parseAudience("https://api.servflo.ai:8443/")?.aud).toBe("https://api.servflo.ai:8443");
		for (const bad of ["", "http://api.servflo.ai", "https://api.servflo.ai/v1", "https://u:p@api.servflo.ai", "https://api.servflo.ai?x=1", "*.servflo.ai", "api servflo", "ftp://x.ai", 42, null]) {
			expect([bad, parseAudience(bad)]).toEqual([bad, null]);
		}
	});

	it("matches a host to an origin with that host, never another host or origin", () => {
		expect(audienceMatches("api.servflo.ai", "API.SERVFLO.AI")).toBe(true);
		expect(audienceMatches("https://api.servflo.ai", "api.servflo.ai")).toBe(true);
		expect(audienceMatches("api.servflo.ai", "https://api.servflo.ai")).toBe(true);
		expect(audienceMatches("https://api.servflo.ai", "https://api.servflo.ai:8443")).toBe(false);
		expect(audienceMatches("api.servflo.ai", "servflo.ai")).toBe(false);
		expect(audienceMatches("api.servflo.ai.evil.example", "api.servflo.ai")).toBe(false);
	});

	it("takes at most 32 well-formed scopes and decides by the strongest", () => {
		expect(parseScopes(undefined)).toEqual([]);
		expect(parseScopes(["jobs.read", "jobs.read", "invoices:write"])).toEqual(["jobs.read", "invoices:write"]);
		expect(parseScopes(["has space"])).toBeNull();
		expect(parseScopes("jobs.read")).toBeNull();
		expect(parseScopes(Array.from({ length: 33 }, (_, i) => `s${i}`))).toBeNull();
		expect(parseScopes(["x".repeat(65)])).toBeNull();
		expect(actionOfScopes([])).toBe("read");
		expect(actionOfScopes(["jobs.read"])).toBe("read");
		expect(actionOfScopes(["jobs.read", "invoices.write"])).toBe("write");
		expect(actionOfScopes(["jobs.delete", "invoices.write"])).toBe("delete");
		expect(actionOfScopes(["jobs.list"])).toBe("write");
	});

	it("refuses malformed asks", () => {
		expect(parsePassportRequest(null)[0]).toBeTruthy();
		expect(parsePassportRequest([])[0]).toBeTruthy();
		expect(parsePassportRequest({})[0]).toBeTruthy();
		expect(parsePassportRequest({ audience: "api.servflo.ai", scopes: "jobs.read" })[0]).toBeTruthy();
		expect(parsePassportRequest({ audience: "api.servflo.ai", onBehalfOf: "a b" })[0]).toBeTruthy();
		expect(parsePassportRequest({ audience: "api.servflo.ai", scopes: ["jobs.read"], onBehalfOf: PERSON.id })[1]).toMatchObject({ scopes: ["jobs.read"], onBehalfOf: PERSON.id });
	});
});

describe("the pairwise person id", () => {
	it("is base64url HMAC-SHA256 of the person and the receiver, 22 characters, stable per receiver and different across them", () => {
		const expected = createHmac("sha256", "s3cret").update(`${PERSON.id}\napi.servflo.ai`).digest("base64url").slice(0, 22);
		expect(pairwiseId("s3cret", PERSON.id, "api.servflo.ai")).toBe(expected);
		expect(expected).toHaveLength(22);
		expect(pairwiseId("s3cret", PERSON.id, "api.servflo.ai")).toBe(expected);
		expect(pairwiseId("s3cret", PERSON.id, "api.demo.ai")).not.toBe(expected);
		expect(pairwiseId("other", PERSON.id, "api.servflo.ai")).not.toBe(expected);
	});

	it("uses its own secret, else one derived from the server key, a development value only outside production", () => {
		expect(pairwiseSecret({ SHIELD360_AGENT_PASSPORT_SECRET: "own" }).toString()).toBe("own");
		const derived = pairwiseSecret({ SHIELD360_VAULT_ENCRYPTION_KEY: "vault" });
		expect(derived.equals(createHash("sha256").update("agent-passport-pairwise\u0000vault").digest())).toBe(true);
		expect(pairwiseSecret({ NODE_ENV: "development" }).length).toBeGreaterThan(0);
		expect(() => pairwiseSecret({ NODE_ENV: "production" })).toThrow();
	});

	it("keeps only an email's domain", () => {
		expect(emailDomain("Dana.Lee@NorthWind.Example")).toBe("northwind.example");
		expect(emailDomain("nobody")).toBeNull();
		expect(emailDomain(null)).toBeNull();
	});
});

describe("verifying a passport", () => {
	it("accepts a good one, signed EdDSA with the typed header", async () => {
		const token = signPassport(claims(), KEY);
		expect(header(token)).toEqual({ alg: "EdDSA", typ: "shield360-agent+jwt", kid: KEY.keyId });
		const result = await check(token);
		expect(result).toMatchObject({ valid: true, kid: KEY.keyId });
		// Checking twice is fine: replay is the receiver's own store.
		expect((await check(token)).valid).toBe(true);
		expect((await check(token, { audience: "https://api.servflo.ai" })).valid).toBe(true);
	});

	it("names each failure with its reason code, in order", async () => {
		const good = signPassport(claims(), KEY);
		expect(await check("not-a-token")).toEqual({ valid: false, reason: "malformed" });
		expect(await check(42)).toEqual({ valid: false, reason: "malformed" });
		// A mandate proof is not a passport.
		const proof = signProof({ ...(claims() as any), principal: {}, mandate: {}, payment: {}, approval: {} }, KEY);
		expect(parseProof(proof)).not.toBeNull();
		expect(await check(proof)).toEqual({ valid: false, reason: "malformed" });
		// Another algorithm, even "none", is refused before any key is looked at.
		const [h, b] = good.split(".");
		const none = `${Buffer.from(JSON.stringify({ alg: "none", typ: "shield360-agent+jwt", kid: KEY.keyId })).toString("base64url")}.${b}.AAAA`;
		expect(await check(none)).toEqual({ valid: false, reason: "unsupported_alg" });
		const hs = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "shield360-agent+jwt", kid: KEY.keyId })).toString("base64url")}.${b}.AAAA`;
		expect(await check(hs)).toEqual({ valid: false, reason: "unsupported_alg" });
		expect(await check(signPassport(claims({ iss: "https://evil.example" }), KEY))).toEqual({ valid: false, reason: "untrusted_issuer" });
		expect(await check(signPassport(claims(), OTHER_KEY))).toEqual({ valid: false, reason: "unknown_key" });
		// Signed by another key under this key's id, or tampered with.
		expect(await check(signPassport(claims(), { ...OTHER_KEY, keyId: KEY.keyId }))).toEqual({ valid: false, reason: "bad_signature" });
		const tampered = `${h}.${Buffer.from(JSON.stringify(claims({ aud: "api.demo.ai" }))).toString("base64url")}.${good.split(".")[2]}`;
		expect(await check(tampered, { audience: "api.demo.ai" })).toEqual({ valid: false, reason: "bad_signature" });
	});

	it("checks time with a minute's skew and the five-minute lifetime", async () => {
		const token = signPassport(claims(), KEY);
		expect((await check(token, { now: new Date(NOW.getTime() + 359_000) })).valid).toBe(true);
		expect(await check(token, { now: new Date(NOW.getTime() + 361_000) })).toMatchObject({ valid: false, reason: "expired" });
		expect(await check(signPassport(claims({ iat: SECONDS + 120, exp: SECONDS + 300 }), KEY))).toMatchObject({ valid: false, reason: "not_yet_valid" });
		expect(await check(signPassport(claims({ exp: SECONDS + 301 }), KEY))).toMatchObject({ valid: false, reason: "lifetime_too_long" });
	});

	it("is for one receiver", async () => {
		const token = signPassport(claims(), KEY);
		expect(await check(token, { audience: "api.demo.ai" })).toMatchObject({ valid: false, reason: "wrong_audience" });
	});
});

describe("issuing a passport", () => {
	it("issues the contract's claims, records it and logs the decision under Agent passports", async () => {
		const answer = await issuePassport(AGENT, input({ scopes: ["jobs.read", "invoices.write"], onBehalfOf: PERSON.id }), { environment: "production" }, NOW);
		expect(answer.outcome).toBe("allow");
		const token = answer.passport!;
		const c = decode(token);
		expect(c).toEqual({
			iss: ISSUER,
			sub: "agent:ag_a",
			aud: "api.servflo.ai",
			iat: SECONDS,
			exp: SECONDS + 300,
			jti: answer.passportId,
			agent: {
				id: "ag_a",
				name: "field-bot",
				purpose: "Books field service jobs.",
				status: "enrolled",
				environment: "production",
				risk: "high",
				owner: { domain: "northwind.example" },
				reviewedAt: "2026-09-30T09:00:00.000Z",
				enrolledAt: "2026-08-01T10:00:00.000Z",
			},
			operator: { id: "org_a", name: "Northwind", domain: "northwind.example" },
			act: { sub: pairwiseId("test-pairwise-secret", PERSON.id, "api.servflo.ai"), domain: "northwind.example", assurance: "named" },
			scope: "jobs.read invoices.write",
			decision: { id: answer.decisionId, policyVersion: answer.policyVersion },
		});
		expect(c.jti).toMatch(/^[0-9a-f-]{36}$/);
		expect(answer.expiresAt).toBe(new Date((SECONDS + 300) * 1000).toISOString());
		// The person is never in it: not their id, not their address.
		expect(token).not.toContain(PERSON.id);
		expect(JSON.stringify(c)).not.toContain(PERSON.id);
		expect(JSON.stringify(c)).not.toContain(PERSON.email);
		expect(JSON.stringify(c)).not.toContain("dana");
		// Nor the owner: only their domain.
		expect(JSON.stringify(c)).not.toContain("user_owner");
		expect(JSON.stringify(c)).not.toContain("olu");
		expect(fake.table("agentPassport")).toEqual([expect.objectContaining({ id: c.jti, databaseConfigId: "cfg_a", agentId: "ag_a", audience: "api.servflo.ai", decisionId: answer.decisionId })]);
		const logged = fake.table("agentAuthorizationDecision");
		expect(logged).toEqual([expect.objectContaining({ id: answer.decisionId, point: "agent_passports", dimension: "destination", target: "api.servflo.ai", action: "write", outcome: "allow", onBehalfOfUserId: PERSON.id })]);
		expect((await check(token)).valid).toBe(true);
	});

	it("leaves out act, scope and the operator's domain when there are none", async () => {
		fake.tables.organisationSsoDomain = [];
		const answer = await issuePassport(AGENT, input({ audience: "https://eu.demo.ai" }), { environment: "production" }, NOW);
		const c = decode(answer.passport!);
		expect(c.aud).toBe("https://eu.demo.ai");
		expect(c.operator.domain).toBeNull();
		expect("act" in c).toBe(false);
		expect("scope" in c).toBe(false);
	});

	it("is decided like any destination: list, run context, kill switch, the person's own permission", async () => {
		expect((await issuePassport(AGENT, input({ audience: "api.elsewhere.example" }), { environment: "production" }, NOW)).reason).toBe("destination_not_approved");
		expect((await issuePassport(AGENT, input(), { environment: "staging" }, NOW)).reason).toBe("run_context");
		// A viewer may let agents read for them, not write.
		expect((await issuePassport(AGENT, input({ scopes: ["jobs.read"], onBehalfOf: "user_viewer" }), { environment: "production" }, NOW)).outcome).toBe("allow");
		expect((await issuePassport(AGENT, input({ scopes: ["invoices.write"], onBehalfOf: "user_viewer" }), { environment: "production" }, NOW)).reason).toBe("delegator_not_permitted");
		fake.table("agentAuthorizationProfile")[0].killedAt = NOW;
		expect((await issuePassport(AGENT, input(), { environment: "production" }, NOW)).reason).toBe("kill_switch");
		const denials = fake.table("agentAuthorizationDecision").filter((d) => d.outcome === "deny");
		expect(denials).toHaveLength(4);
		expect(denials.every((d) => d.point === "agent_passports")).toBe(true);
		// Only the allowed ask got a passport.
		expect(fake.table("agentPassport")).toHaveLength(1);
	});

	it("asks for approval when the agent may ask for the destination", async () => {
		fake.table("agentAuthorizationProfile")[0].elevationAllowed = true;
		fake.table("agentElevationRequest").push({ id: "el_1", databaseConfigId: "cfg_a", agentId: "ag_a", dimension: "destination", target: "api.elsewhere.example", action: "read", status: "pending", createdAt: NOW });
		const answer = await issuePassport(AGENT, input({ audience: "api.elsewhere.example" }), { environment: "production" }, NOW);
		expect(answer.outcome).toBe("needs_approval");
		expect(answer.passport).toBeUndefined();
	});

	it("does not issue a passport it cannot record", async () => {
		fake.db.agentPassport.create.mockRejectedValueOnce(new Error("db down"));
		await expect(issuePassport(AGENT, input(), { environment: "production" }, NOW)).rejects.toMatchObject({ status: 503, code: "passport_unrecorded" });
	});
});

describe("how strongly the person is stood behind", () => {
	const actOf = async (onBehalfOf?: string) => decode((await issuePassport(AGENT, input({ scopes: ["jobs.read"], ...(onBehalfOf ? { onBehalfOf } : {}) }), { environment: "production", onBehalfOf: onBehalfOf ? undefined : "someone@partner.example" }, NOW)).passport!).act;

	it("is delegated by a live mandate the person gave this agent, naming it", async () => {
		fake.table("agentMandate").push(
			{ id: "md_old", databaseConfigId: "cfg_a", agentId: "ag_a", grantorUserId: PERSON.id, revokedAt: NOW, expiresAt: new Date(NOW.getTime() + 86_400_000) },
			{ id: "md_live", databaseConfigId: "cfg_a", agentId: "ag_a", grantorUserId: PERSON.id, revokedAt: null, expiresAt: new Date("2026-11-15T00:00:00.000Z") },
			{ id: "md_other_agent", databaseConfigId: "cfg_a", agentId: "ag_other", grantorUserId: PERSON.id, revokedAt: null, expiresAt: new Date("2026-12-01T00:00:00.000Z") }
		);
		expect(await actOf(PERSON.id)).toEqual({
			sub: pairwiseId("test-pairwise-secret", PERSON.id, "api.servflo.ai"),
			domain: "northwind.example",
			assurance: "delegated",
			via: "mandate",
			mandate: { id: "md_live", expiresAt: "2026-11-15T00:00:00.000Z" },
		});
	});

	it("is delegated by a live OAuth consent the person gave at the gateway", async () => {
		fake.table("agentOAuthToken").push(
			{ id: "tok_used", databaseConfigId: "cfg_a", agentId: "ag_a", userId: PERSON.id, kind: "refresh", revokedAt: null, usedAt: NOW, expiresAt: new Date(NOW.getTime() + 86_400_000) },
			{ id: "tok_code", databaseConfigId: "cfg_a", agentId: "ag_a", userId: PERSON.id, kind: "code", revokedAt: null, usedAt: null, expiresAt: new Date(NOW.getTime() + 60_000) }
		);
		expect((await actOf(PERSON.id))?.assurance).toBe("named");
		fake.table("agentOAuthToken").push({ id: "tok_live", databaseConfigId: "cfg_a", agentId: "ag_a", userId: PERSON.id, kind: "refresh", revokedAt: null, usedAt: null, expiresAt: new Date(NOW.getTime() + 86_400_000) });
		expect(await actOf(PERSON.id)).toEqual({ sub: expect.any(String), domain: "northwind.example", assurance: "delegated", via: "oauth_consent" });
	});

	it("is named for a member with no standing grant, and unverified for someone who is not a member", async () => {
		expect((await actOf(PERSON.id))?.assurance).toBe("named");
		const unknown = await actOf();
		expect(unknown).toEqual({ sub: pairwiseId("test-pairwise-secret", delegatorRef("someone@partner.example"), "api.servflo.ai"), domain: "partner.example", assurance: "unverified" });
		expect(JSON.stringify(unknown)).not.toContain("someone");
		// Not an email: no domain.
		const byId = decode((await issuePassport(AGENT, input({ onBehalfOf: "ext_user_42" }), { environment: "production" }, NOW)).passport!).act;
		expect(byId).toMatchObject({ domain: null, assurance: "unverified" });
	});

	it("refuses a person it does not know when the profile requires one, as before", async () => {
		fake.table("agentAuthorizationProfile")[0].requireKnownDelegator = true;
		expect((await issuePassport(AGENT, input({ onBehalfOf: "ext_user_42" }), { environment: "production" }, NOW)).reason).toBe("delegator_unknown");
	});

	it("is weakened, never strengthened, by the online check", async () => {
		fake.table("agentMandate").push({ id: "md_live", databaseConfigId: "cfg_a", agentId: "ag_a", grantorUserId: PERSON.id, revokedAt: null, expiresAt: new Date("2026-11-15T00:00:00.000Z") });
		const delegated = (await issuePassport(AGENT, input({ onBehalfOf: PERSON.id }), { environment: "production" }, NOW)).passport!;
		expect(await verifyPassportOnline(delegated, "api.servflo.ai", NOW)).toEqual({ valid: true, assurance: "delegated" });
		fake.table("agentMandate")[0].revokedAt = NOW;
		expect(await verifyPassportOnline(delegated, "api.servflo.ai", NOW)).toEqual({ valid: true, assurance: "named", reason: "mandate_revoked" });
		// A new consent does not make an earlier passport stronger.
		const named = (await issuePassport(AGENT, input({ onBehalfOf: PERSON.id }), { environment: "production" }, NOW)).passport!;
		fake.table("agentOAuthToken").push({ id: "tok_live", databaseConfigId: "cfg_a", agentId: "ag_a", userId: PERSON.id, kind: "access", revokedAt: null, usedAt: null, expiresAt: new Date(NOW.getTime() + 3_600_000) });
		expect(await verifyPassportOnline(named, "api.servflo.ai", NOW)).toEqual({ valid: true, assurance: "named" });
		const consented = (await issuePassport(AGENT, input({ onBehalfOf: PERSON.id }), { environment: "production" }, NOW)).passport!;
		expect(await verifyPassportOnline(consented, "api.servflo.ai", NOW)).toEqual({ valid: true, assurance: "delegated" });
		fake.table("agentOAuthToken")[0].revokedAt = NOW;
		expect(await verifyPassportOnline(consented, "api.servflo.ai", NOW)).toEqual({ valid: true, assurance: "named", reason: "consent_revoked" });
		// The person left the organisation.
		fake.tables.organisationUser = fake.table("organisationUser").filter((u) => u.userId !== PERSON.id);
		expect(await verifyPassportOnline(named, "api.servflo.ai", NOW)).toEqual({ valid: true, assurance: "unverified", reason: "delegator_removed" });
		// Without act there is no assurance.
		const plain = (await issuePassport(AGENT, input(), { environment: "production" }, NOW)).passport!;
		expect(await verifyPassportOnline(plain, "api.servflo.ai", NOW)).toEqual({ valid: true });
	});
});

describe("the online check", () => {
	const issued = async (aud = "api.servflo.ai") => (await issuePassport(AGENT, input({ audience: aud }), { environment: "production" }, NOW)).passport!;

	it("is valid while the agent is good, however often it is asked, and revoked once its kill switch is pulled or token revoked", async () => {
		const token = await issued();
		expect(await verifyPassportOnline(token, "api.servflo.ai", NOW)).toEqual({ valid: true });
		expect(await verifyPassportOnline(token, "https://api.servflo.ai", NOW)).toEqual({ valid: true });
		fake.table("agentAuthorizationProfile")[0].killedAt = NOW;
		expect(await verifyPassportOnline(token, "api.servflo.ai", NOW)).toEqual({ valid: false, reason: "revoked" });
		fake.table("agentAuthorizationProfile")[0].killedAt = null;
		fake.table("agentIdentity")[0].revokedAt = NOW;
		expect(await verifyPassportOnline(token, "api.servflo.ai", NOW)).toEqual({ valid: false, reason: "revoked" });
	});

	it("knows only passports issued here, and says nothing else about them", async () => {
		const token = await issued();
		// Signed with this deployment's key but never issued (or its record aged out).
		const forged = signPassport({ ...decode(token), jti: "8a7c2b1e-0000-4000-8000-00000000ffff" }, KEY);
		expect(await verifyPassportOnline(forged, "api.servflo.ai", NOW)).toEqual({ valid: false, reason: "unknown_passport" });
		// The record names another agent.
		const other = signPassport({ ...decode(token), sub: "agent:ag_other" }, KEY);
		expect(await verifyPassportOnline(other, "api.servflo.ai", NOW)).toEqual({ valid: false, reason: "unknown_passport" });
		expect(await verifyPassportOnline(token, "api.demo.ai", NOW)).toEqual({ valid: false, reason: "wrong_audience" });
		// Only in the environment whose key signed it: a record of another environment is not this passport.
		fake.table("agentPassport")[0].databaseConfigId = "cfg_b";
		expect(await verifyPassportOnline(token, "api.servflo.ai", NOW)).toEqual({ valid: false, reason: "unknown_passport" });
		fake.table("agentPassport")[0].databaseConfigId = "cfg_a";
		expect(await verifyPassportOnline(token, "api.servflo.ai", new Date(NOW.getTime() + 600_000))).toEqual({ valid: false, reason: "expired" });
		expect(await verifyPassportOnline("x.y.z", "api.servflo.ai", NOW)).toEqual({ valid: false, reason: "malformed" });
	});

	it("publishes one key by its id and lets records age out after expiry", async () => {
		expect(await publishedPassportKey(KEY.keyId)).toMatchObject({ kty: "OKP", crv: "Ed25519", kid: KEY.keyId, alg: "EdDSA", use: "sig" });
		expect(await publishedPassportKey("nope")).toBeNull();
		await issued();
		expect(await pruneIssuedPassports(new Date(NOW.getTime() + 600_000))).toBe(0);
		expect(await pruneIssuedPassports(new Date(NOW.getTime() + 2 * 3_600_000))).toBe(1);
		expect(fake.table("agentPassport")).toEqual([]);
	});
});
