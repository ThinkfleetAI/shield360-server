/**
 * @jest-environment node
 *
 * SHIELD: agent mandates — a person's bounded authority for an agent to pay.
 * The rules pick a mandate or name the first term none meets; payments are a
 * resource type of the one decision function, so the kill switch and the
 * grantor's own permission come first; the payment is counted under the
 * agent's lock and over-spending is refused; a payment above the threshold
 * waits for a yes and is made once; and the proof of authority verifies with
 * the published key, and fails when tampered with, expired, for another
 * merchant, or after the mandate is revoked.
 */
import { generateKeyPairSync } from "crypto";
import { createFakeDb } from "../../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
const KEY = (() => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return { keyId: "kid_test_1", publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
})();
jest.mock("@/lib/platform/ai-code/attestation", () => ({ getAttestationKey: jest.fn(async () => KEY) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));

import { decide } from "@/lib/platform/agent-authorization/decide";
import { killAgent } from "@/lib/platform/agent-authorization/profiles";
import { authorizePayment, parsePaymentRequest, type PaymentRequestInput } from "@/lib/platform/agent-authorization/mandates/authorize";
import { checkProof, parseProof, signProof } from "@/lib/platform/agent-authorization/mandates/proof";
import { ensurePaymentResourceType, evaluatePayment, PAYMENT_ACTION } from "@/lib/platform/agent-authorization/mandates/rules";
import { MandateError, createMandate, decidePayment, parseMandateInput, revokeMandate } from "@/lib/platform/agent-authorization/mandates/store";
import { publishedProofKey, verifyProof } from "@/lib/platform/agent-authorization/mandates/verify";
import type { AgentState, MandateState } from "@/lib/platform/agent-authorization/types";

const NOW = new Date("2026-10-27T12:00:00.000Z");
const DAY = 86_400_000;
const AGENT = { id: "ag_a", name: "procurement-bot", tenantId: "cfg_a" };
const GRANTOR = "user_grantor";

const mandate = (patch: Partial<MandateState> = {}): MandateState => ({
	id: "md_1",
	grantorUserId: GRANTOR,
	currency: "USD",
	perPaymentMinor: 5_000,
	totalMinor: 20_000,
	usedMinor: 0,
	approvalAboveMinor: null,
	counterparties: ["shop.example.com", "*.vendor.example"],
	expiresAt: new Date(NOW.getTime() + 30 * DAY).toISOString(),
	revokedAt: null,
	...patch,
});
const ask = (patch = {}) => ({ amountMinor: 1_999, currency: "USD", counterparty: "shop.example.com", ...patch });

describe("which mandate allows a payment", () => {
	it("allows within the terms and names the first term no mandate meets", () => {
		expect(evaluatePayment([mandate()], ask(), NOW)).toEqual({ allow: true, reason: "mandate_granted", mandateId: "md_1" });
		expect(evaluatePayment([mandate()], ask({ counterparty: "eu.vendor.example" }), NOW).allow).toBe(true);
		expect(evaluatePayment([], ask(), NOW).reason).toBe("mandate_none");
		expect(evaluatePayment([mandate({ revokedAt: NOW.toISOString() })], ask(), NOW).reason).toBe("mandate_none");
		expect(evaluatePayment([mandate({ expiresAt: NOW.toISOString() })], ask(), NOW).reason).toBe("mandate_none");
		expect(evaluatePayment([mandate()], ask({ currency: "EUR" }), NOW).reason).toBe("mandate_currency");
		expect(evaluatePayment([mandate()], ask({ counterparty: "evil.example.com" }), NOW).reason).toBe("mandate_counterparty");
		// "*.vendor.example" is its subdomains, not the bare name or a look-alike.
		expect(evaluatePayment([mandate()], ask({ counterparty: "vendor.example" }), NOW).reason).toBe("mandate_counterparty");
		expect(evaluatePayment([mandate()], ask({ counterparty: "evilvendor.example" }), NOW).reason).toBe("mandate_counterparty");
		expect(evaluatePayment([mandate()], ask({ amountMinor: 5_001 }), NOW).reason).toBe("mandate_per_payment");
		expect(evaluatePayment([mandate({ usedMinor: 19_000 })], ask(), NOW).reason).toBe("mandate_exhausted");
		expect(evaluatePayment([mandate()], ask({ amountMinor: 0 }), NOW).allow).toBe(false);
		expect(evaluatePayment([mandate()], ask({ amountMinor: 1.5 }), NOW).allow).toBe(false);
	});

	it("asks for approval above the threshold, prefers a mandate that needs none, and keeps to a named one", () => {
		const gated = mandate({ id: "md_gated", approvalAboveMinor: 1_000 });
		expect(evaluatePayment([gated], ask(), NOW)).toEqual({ allow: false, reason: "mandate_approval", mandateId: "md_gated", needsApproval: true });
		expect(evaluatePayment([gated], ask({ approved: true }), NOW).allow).toBe(true);
		expect(evaluatePayment([gated, mandate({ id: "md_open", expiresAt: new Date(NOW.getTime() + 60 * DAY).toISOString() })], ask(), NOW)).toMatchObject({ allow: true, mandateId: "md_open" });
		expect(evaluatePayment([gated, mandate({ id: "md_open" })], ask({ mandateId: "md_gated" }), NOW).reason).toBe("mandate_approval");
	});
});

describe("payments in the one decision function", () => {
	const state = (patch: Partial<AgentState> = {}): AgentState => ({
		agent: { id: "ag_a", name: "procurement-bot", tenantId: "cfg_a", revokedAt: null },
		profile: null,
		grants: [],
		dataAuthorizations: [],
		elevations: [],
		pending: [],
		orgModels: null,
		spend: { todayUsd: 0, monthUsd: 0 },
		mandates: [mandate()],
		...patch,
	});
	const request = (delegatorActions: ("read" | "write" | "delete")[] = ["read", "write"], attributes: Record<string, string | number | boolean> = { amountMinor: 1_999, currency: "USD" }) => ({
		target: { kind: "extension" as const, resource: { type: "payment", id: "shop.example.com" }, action: PAYMENT_ACTION, attributes },
		environment: "",
		delegator: { label: GRANTOR, userId: GRANTOR, verified: true, actions: delegatorActions },
	});

	beforeAll(() => ensurePaymentResourceType());

	it("allows with the mandate's own reason, and refuses when the grantor may not let agents change things for them", () => {
		expect(decide(state(), request(), NOW)).toMatchObject({ outcome: "allow", reason: "mandate_granted", dimension: "extension" });
		expect(decide(state(), request(["read"]), NOW)).toMatchObject({ outcome: "deny", reason: "delegator_not_permitted" });
	});

	it("puts the kill switch first", () => {
		const killed = state({
			profile: {
				agentId: "ag_a",
				ownerUserId: "owner",
				purpose: "Buys things.",
				riskTier: "medium",
				models: [],
				destinations: [],
				dailySpendUsd: null,
				monthlySpendUsd: null,
				environments: ["*"],
				requireKnownDelegator: false,
				elevationAllowed: true,
				reviewIntervalDays: 90,
				lastReviewedAt: null,
				killedAt: NOW.toISOString(),
				killedByUserId: "owner",
				killReason: "leak",
				createdAt: NOW.toISOString(),
				updatedAt: NOW.toISOString(),
			},
		});
		expect(decide(killed, request(), NOW)).toMatchObject({ outcome: "deny", reason: "kill_switch" });
	});

	it("asks a person above the threshold without pointing the agent at request_access, and changes the policy version with the terms", () => {
		const gated = decide(state({ mandates: [mandate({ approvalAboveMinor: 1_000 })] }), request(), NOW);
		expect(gated).toMatchObject({ outcome: "needs_approval", reason: "mandate_approval" });
		expect(gated.message).not.toMatch(/request_access/);
		expect(decide(state(), request(), NOW).policyVersion).not.toBe(gated.policyVersion);
	});
});

describe("checking the input", () => {
	it("parses a mandate and refuses what is wrong", () => {
		const ok = parseMandateInput({ purpose: "Buys cloud credits", currency: "usd", perPaymentMinor: 5000, totalMinor: 20000, approvalAboveMinor: 1000, counterparties: "Shop.Example.com, *.vendor.example", expiresInDays: 7 }, NOW);
		expect(ok).toMatchObject({ currency: "USD", counterparties: ["shop.example.com", "*.vendor.example"], approvalAboveMinor: 1000 });
		expect(ok.expiresAt.getTime()).toBe(NOW.getTime() + 7 * DAY);
		const bad = (patch: Record<string, unknown>) => () => parseMandateInput({ purpose: "Buys cloud credits", currency: "USD", perPaymentMinor: 5000, totalMinor: 20000, counterparties: ["shop.example.com"], ...patch }, NOW);
		expect(bad({ currency: "dollars" })).toThrow(MandateError);
		expect(bad({ perPaymentMinor: 30000 })).toThrow(MandateError);
		expect(bad({ perPaymentMinor: -1 })).toThrow(MandateError);
		expect(bad({ approvalAboveMinor: 5000 })).toThrow(MandateError);
		expect(bad({ counterparties: ["not a host"] })).toThrow(MandateError);
		expect(bad({ counterparties: [] })).toThrow(MandateError);
		expect(bad({ expiresInDays: 91 })).toThrow(MandateError);
		expect(bad({ purpose: "x" })).toThrow(MandateError);
	});

	it("parses an agent's payment request strictly", () => {
		expect(parsePaymentRequest({ amountMinor: 1999, currency: "usd", counterparty: "Shop.Example.com", reference: "order-42" })).toEqual([
			null,
			{ amountMinor: 1999, currency: "USD", counterparty: "shop.example.com", reference: "order-42", mandateId: null, paymentId: null },
		]);
		for (const body of [null, [], { amountMinor: "1999", currency: "USD", counterparty: "shop.example.com" }, { amountMinor: 19.99, currency: "USD", counterparty: "shop.example.com" }, { amountMinor: 1999, currency: "USD", counterparty: "a b" }, { amountMinor: 1999, currency: "USD", counterparty: "shop.example.com", paymentId: "../x" }]) {
			expect(parsePaymentRequest(body)[1]).toBeNull();
		}
	});
});

describe("paying end to end", () => {
	const input = (patch: Partial<PaymentRequestInput> = {}): PaymentRequestInput => ({ amountMinor: 1_999, currency: "USD", counterparty: "shop.example.com", reference: "order-42", mandateId: null, paymentId: null, ...patch });

	beforeEach(() => {
		jest.clearAllMocks();
		for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
		const t = fake.table;
		t("project").push({ id: "proj_a", organisationId: "org_a" });
		t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
		t("user").push({ id: GRANTOR, email: "grantor@northwind.example" }, { id: "user_viewer", email: "viewer@northwind.example" }, { id: "user_approver", email: "approver@northwind.example" });
		t("organisationUser").push(
			{ organisationId: "org_a", userId: GRANTOR, role: "member", roleId: null },
			{ organisationId: "org_a", userId: "user_viewer", role: "viewer", roleId: null },
			{ organisationId: "org_a", userId: "user_approver", role: "member", roleId: null }
		);
		t("agentIdentity").push({ id: "ag_a", name: "procurement-bot", databaseConfigId: "cfg_a", revokedAt: null, createdByUserId: "owner" });
		t("agentAuthorizationProfile").push({ agentId: "ag_a", databaseConfigId: "cfg_a", ownerUserId: "owner", purpose: "Buys cloud credits.", riskTier: "medium", models: [], destinations: [], dailySpendUsd: null, monthlySpendUsd: null, environments: ["*"], requireKnownDelegator: false, elevationAllowed: true, reviewIntervalDays: 90, lastReviewedAt: null, killedAt: null, killedByUserId: null, killReason: "", createdAt: NOW, updatedAt: NOW });
		t("attestationKey").push({ databaseConfigId: "cfg_a", keyId: KEY.keyId, publicKeyPem: KEY.publicKeyPem });
	});

	const give = (patch: Record<string, unknown> = {}, userId = GRANTOR) =>
		createMandate("cfg_a", "ag_a", userId, parseMandateInput({ purpose: "Buys cloud credits", currency: "USD", perPaymentMinor: 5000, totalMinor: 6000, counterparties: ["shop.example.com"], ...patch }, NOW));

	it("lets only a person whose role lets agents act for them give a mandate, for an enrolled agent", async () => {
		await expect(give({}, "user_viewer")).rejects.toMatchObject({ status: 403 });
		fake.table("agentAuthorizationProfile")[0].killedAt = NOW;
		await expect(give()).rejects.toMatchObject({ status: 409 });
		fake.table("agentAuthorizationProfile")[0].killedAt = null;
		await expect(give()).resolves.toMatchObject({ id: expect.any(String) });
		await expect(createMandate("cfg_b", "ag_a", GRANTOR, parseMandateInput({ purpose: "Buys cloud credits", currency: "USD", perPaymentMinor: 50, totalMinor: 60, counterparties: ["shop.example.com"] }, NOW))).rejects.toMatchObject({ status: 404 });
	});

	it("counts each payment, issues a proof that verifies, and refuses the payment that would pass the total", async () => {
		const { id } = await give();
		const first = await authorizePayment(AGENT, input({ amountMinor: 4_000 }), {}, NOW);
		expect(first).toMatchObject({ outcome: "allow", reason: "mandate_granted", mandateId: id });
		expect(first.proof).toBeTruthy();
		expect(fake.table("agentMandate")[0].usedMinor).toBe(4_000);
		expect(fake.table("agentAuthorizationDecision")[0]).toMatchObject({ point: "payments", dimension: "extension", outcome: "allow", target: "payment:shop.example.com", onBehalfOfUserId: GRANTOR });

		const second = await authorizePayment(AGENT, input({ amountMinor: 2_500 }), {}, NOW);
		expect(second).toMatchObject({ outcome: "deny", reason: "mandate_exhausted" });
		expect(second.proof).toBeUndefined();
		expect(fake.table("agentMandate")[0].usedMinor).toBe(4_000);

		const parsed = parseProof(first.proof!)!;
		expect(parsed.kid).toBe(KEY.keyId);
		expect(parsed.claims).toMatchObject({ aud: "shop.example.com", jti: first.paymentId, sub: "agent:ag_a", payment: { amount_minor: 4_000, currency: "USD" }, principal: { verified: true } });
		// The grantor appears only by a one-way reference.
		expect(first.proof).not.toContain(GRANTOR);
		expect(Buffer.from(first.proof!.split(".")[1], "base64url").toString()).not.toContain("grantor@");

		expect(await verifyProof(first.proof!, "shop.example.com", NOW)).toMatchObject({ valid: true, payment: { status: "authorized" }, mandate: { status: "active" } });
		expect(await verifyProof(first.proof!, "other.example.com", NOW)).toMatchObject({ valid: false, reason: "audience" });
		expect(await verifyProof(first.proof!, null, new Date(NOW.getTime() + 301_000))).toMatchObject({ valid: false, reason: "expired" });
		const [h, b, s] = first.proof!.split(".");
		const tampered = Buffer.from(b, "base64url").toString().replace('"amount_minor":4000', '"amount_minor":400000');
		expect(await verifyProof(`${h}.${Buffer.from(tampered).toString("base64url")}.${s}`, null, NOW)).toMatchObject({ valid: false, reason: "signature" });
		expect(await verifyProof("not.a.proof", null, NOW)).toMatchObject({ valid: false, reason: "malformed" });

		await revokeMandate("cfg_a", id, GRANTOR, false, NOW);
		expect(await verifyProof(first.proof!, null, NOW)).toMatchObject({ valid: false, reason: "mandate_revoked" });
		expect(await authorizePayment(AGENT, input({ amountMinor: 100 }), {}, NOW)).toMatchObject({ outcome: "deny", reason: "mandate_none" });
	});

	it("waits for a person's yes above the threshold, then makes that exact payment once", async () => {
		await give({ approvalAboveMinor: 1_000 });
		const waiting = await authorizePayment(AGENT, input(), {}, NOW);
		expect(waiting).toMatchObject({ outcome: "needs_approval", reason: "mandate_approval", paymentId: expect.any(String) });
		expect(waiting.proof).toBeUndefined();
		// Asking again does not queue it twice.
		expect((await authorizePayment(AGENT, input(), {}, NOW)).paymentId).toBe(waiting.paymentId);
		expect(fake.table("agentMandatePayment")).toHaveLength(1);
		expect(fake.table("agentMandate")[0].usedMinor).toBe(0);

		await expect(authorizePayment(AGENT, input({ paymentId: waiting.paymentId }), {}, NOW)).rejects.toMatchObject({ status: 409 });
		await expect(decidePayment("cfg_a", waiting.paymentId!, "user_viewer", true, false, NOW)).rejects.toMatchObject({ status: 403 });
		await expect(decidePayment("cfg_a", waiting.paymentId!, GRANTOR, true, false, NOW)).resolves.toMatchObject({ status: "approved" });
		await expect(decidePayment("cfg_a", waiting.paymentId!, GRANTOR, true, false, NOW)).rejects.toMatchObject({ status: 409 });

		// Not a different amount under the same approval.
		await expect(authorizePayment(AGENT, input({ paymentId: waiting.paymentId, amountMinor: 4_999 }), {}, NOW)).rejects.toMatchObject({ status: 409 });
		const made = await authorizePayment(AGENT, input({ paymentId: waiting.paymentId }), {}, NOW);
		expect(made).toMatchObject({ outcome: "allow", paymentId: waiting.paymentId });
		expect(parseProof(made.proof!)!.claims.approval).toEqual({ required: true, approver_ref: expect.stringMatching(/^ref_/) });
		expect(fake.table("agentMandate")[0].usedMinor).toBe(1_999);
		await expect(authorizePayment(AGENT, input({ paymentId: waiting.paymentId }), {}, NOW)).rejects.toMatchObject({ status: 409 });
	});

	it("stops paying for someone whose role no longer lets agents act for them", async () => {
		await give();
		fake.table("organisationUser").find((o) => o.userId === GRANTOR)!.role = "viewer";
		expect(await authorizePayment(AGENT, input(), {}, NOW)).toMatchObject({ outcome: "deny", reason: "delegator_not_permitted" });
	});

	it("revokes every mandate with the kill switch, and lapses payments waiting", async () => {
		await give({ approvalAboveMinor: 1_000 });
		await authorizePayment(AGENT, input(), {}, NOW);
		await killAgent("cfg_a", "ag_a", "owner", "Leaked token", NOW);
		expect(fake.table("agentMandate")[0].revokedAt).toEqual(NOW);
		expect(fake.table("agentMandatePayment")[0].status).toBe("lapsed");
	});

	it("only lets the grantor or a manager revoke", async () => {
		const { id } = await give();
		await expect(revokeMandate("cfg_a", id, "user_approver", false, NOW)).rejects.toMatchObject({ status: 403 });
		await expect(revokeMandate("cfg_b", id, GRANTOR, true, NOW)).rejects.toMatchObject({ status: 404 });
		await expect(revokeMandate("cfg_a", id, "user_approver", true, NOW)).resolves.toMatchObject({ revoked: true });
	});

	it("publishes one key by its id, as PEM and JWK", async () => {
		const key = await publishedProofKey(KEY.keyId);
		expect(key).toMatchObject({ kid: KEY.keyId, algorithm: "EdDSA", jwk: { kty: "OKP", crv: "Ed25519", kid: KEY.keyId, alg: "EdDSA" } });
		expect(key!.publicKey).not.toContain("PRIVATE");
		expect(await publishedProofKey("kid_unknown")).toBeNull();
	});
});

describe("the proof's format", () => {
	it("is a compact JWS a JOSE library reads, signed with EdDSA", () => {
		const claims = { iss: "https://app.example", sub: "agent:a", aud: "shop.example.com", jti: "p1", iat: 1, exp: 4_000_000_000 } as never;
		const token = signProof(claims, KEY);
		const [header] = token.split(".");
		expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "EdDSA", typ: "shield360-mandate+jwt", kid: KEY.keyId });
		expect(checkProof(parseProof(token)!, KEY.publicKeyPem, NOW)).toMatchObject({ ok: true });
		const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
		expect(checkProof(parseProof(token)!, other, NOW)).toEqual({ ok: false, reason: "signature" });
		// Another type or algorithm is not read as a proof.
		const none = `${Buffer.from(JSON.stringify({ alg: "none", typ: "shield360-mandate+jwt", kid: "k" })).toString("base64url")}.${token.split(".")[1]}.${token.split(".")[2]}`;
		expect(parseProof(none)).toBeNull();
	});
});
