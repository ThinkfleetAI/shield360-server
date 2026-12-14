/**
 * @jest-environment node
 *
 * SHIELD: agent mandates' API. A mandate is given by the signed-in person,
 * never named in the body, and only when their role lets agents act for them;
 * an auditor changes nothing; revoking is the grantor's or a manager's and
 * deciding a payment the grantor's or an approver's. Another environment's
 * agent, mandate or payment is not found. Malformed JSON is a 400, and the
 * audit carries terms, not the purpose text. The agent's own route needs its
 * token; the merchant's routes need nothing and list nothing.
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
	return { keyId: "kid_routes_1", publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
})();
jest.mock("@/lib/platform/ai-code/attestation", () => ({ getAttestationKey: jest.fn(async () => KEY) }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (h: unknown) => h }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async () => "org_a"),
}));
jest.mock("@/lib/platform/vault/external/request", () => ({ storeRequestTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }) }));
jest.mock("@/lib/platform/agent-authorization/principal", () => ({ resolveAgentPrincipal: jest.fn() }));

import * as Mandates from "@/app/api/agent-authorization/agents/[id]/mandates/route";
import * as Mandate from "@/app/api/agent-authorization/mandates/[id]/route";
import * as Payment from "@/app/api/agent-authorization/mandates/payments/[id]/route";
import * as Authorize from "@/app/api/agent-mandates/authorize/route";
import * as Keys from "@/app/api/agent-mandates/keys/route";
import * as Verify from "@/app/api/agent-mandates/verify/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { resolveAgentPrincipal } from "@/lib/platform/agent-authorization/principal";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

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
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const any = (route: unknown) => route as any;
const GRANTOR = "user_grantor";

function as(permissions: string[] | null, userId = GRANTOR, auditor = false) {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions), auditor } : null);
}
const send = (method: string, path: string, body?: string, headers: Record<string, string> = {}) =>
	new Request(`http://localhost${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body === undefined ? {} : { body }) });
const ctx = (id: string) => ({ params: { id } });
const TERMS = { purpose: "Buys cloud credits for the data team", currency: "USD", perPaymentMinor: 5000, totalMinor: 20000, counterparties: ["shop.example.com"], expiresInDays: 7 };
const give = (body: unknown = TERMS, agent = "ag_a") => any(Mandates.POST)(send("POST", `/api/agent-authorization/agents/${agent}/mandates`, typeof body === "string" ? body : JSON.stringify(body)), ctx(agent));

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" });
	t("user").push({ id: GRANTOR, email: "grantor@northwind.example" }, { id: "user_other", email: "other@northwind.example" });
	t("organisationUser").push({ organisationId: "org_a", userId: GRANTOR, role: "analyst", roleId: null }, { organisationId: "org_a", userId: "user_other", role: "analyst", roleId: null });
	t("agentIdentity").push(
		{ id: "ag_a", name: "procurement-bot", databaseConfigId: "cfg_a", revokedAt: null },
		{ id: "ag_b", name: "elsewhere", databaseConfigId: "cfg_b", revokedAt: null }
	);
	const profile = { databaseConfigId: "cfg_a", ownerUserId: "owner", purpose: "Buys.", riskTier: "medium", models: [], destinations: [], dailySpendUsd: null, monthlySpendUsd: null, environments: ["*"], requireKnownDelegator: false, elevationAllowed: true, reviewIntervalDays: 90, lastReviewedAt: null, killedAt: null, killedByUserId: null, killReason: "", createdAt: new Date(), updatedAt: new Date() };
	t("agentAuthorizationProfile").push({ ...profile, agentId: "ag_a" }, { ...profile, agentId: "ag_b", databaseConfigId: "cfg_b" });
	t("attestationKey").push({ databaseConfigId: "cfg_a", keyId: KEY.keyId, publicKeyPem: KEY.publicKeyPem });
	mocked(resolveAgentPrincipal).mockResolvedValue(null);
});

describe("giving a mandate", () => {
	it("is the signed-in person's own, audited without the purpose text; malformed JSON is a 400", async () => {
		as(role("analyst"));
		expect((await give("{bad")).status).toBe(400);
		expect((await give({ ...TERMS, currency: "dollars" })).status).toBe(400);
		const ok = await give({ ...TERMS, grantorUserId: "user_other" });
		expect(ok.status).toBe(201);
		expect(fake.table("agentMandate")[0]).toMatchObject({ agentId: "ag_a", databaseConfigId: "cfg_a", grantorUserId: GRANTOR, usedMinor: 0 });
		const audited = JSON.stringify(mocked(writeAuditEvent).mock.calls);
		expect(audited).toContain("agent_authorization.mandate.create");
		expect(audited).not.toContain("Buys cloud credits");
	});

	it("is refused to a person whose role does not let agents act for them, to an auditor, and to anyone not signed in", async () => {
		fake.table("organisationUser")[0].role = "viewer";
		as(role("analyst"));
		expect((await give()).status).toBe(403);
		as(role("admin"), GRANTOR, true);
		expect((await give()).status).toBe(403);
		as(null);
		expect((await give()).status).toBe(401);
		expect(fake.table("agentMandate")).toEqual([]);
	});

	it("never reaches another environment's agent", async () => {
		as(role("analyst"));
		expect((await give(TERMS, "ag_b")).status).toBe(404);
		expect((await any(Mandates.GET)(send("GET", "/api/agent-authorization/agents/ag_b/mandates"), ctx("ag_b"))).status).toBe(404);
	});
});

describe("revoking and deciding", () => {
	it("lets only the grantor or a manager revoke", async () => {
		as(role("analyst"));
		await give();
		const id = fake.table("agentMandate")[0].id;
		as(role("analyst"), "user_other");
		expect((await any(Mandate.DELETE)(send("DELETE", `/api/agent-authorization/mandates/${id}`), ctx(id))).status).toBe(403);
		as(role("admin"), "user_other");
		expect((await any(Mandate.DELETE)(send("DELETE", `/api/agent-authorization/mandates/${id}`), ctx(id))).status).toBe(200);
		expect(fake.table("agentMandate")[0].revokedAt).toBeInstanceOf(Date);
		expect((await any(Mandate.DELETE)(send("DELETE", "/api/agent-authorization/mandates/../x"), ctx("../x"))).status).toBe(400);
	});

	it("lets only the grantor or an approver decide a waiting payment, and needs a decision", async () => {
		as(role("analyst"));
		await give({ ...TERMS, approvalAboveMinor: 1000 });
		mocked(resolveAgentPrincipal).mockResolvedValue({ id: "ag_a", name: "procurement-bot", tenantId: "cfg_a", via: "agent_token" });
		const asked = await (await any(Authorize.POST)(send("POST", "/api/agent-mandates/authorize", JSON.stringify({ amountMinor: 2500, currency: "USD", counterparty: "shop.example.com" })))).json();
		expect(asked).toMatchObject({ outcome: "needs_approval", reason: "mandate_approval" });
		const id = asked.paymentId;
		const decide = (body: string) => any(Payment.POST)(send("POST", `/api/agent-authorization/mandates/payments/${id}`, body), ctx(id));
		as(role("analyst"), "user_other");
		expect((await decide(JSON.stringify({ decision: "approve" }))).status).toBe(403);
		as(role("analyst"));
		expect((await decide("{bad")).status).toBe(400);
		expect((await decide(JSON.stringify({ decision: "maybe" }))).status).toBe(400);
		expect((await decide(JSON.stringify({ decision: "approve" }))).status).toBe(200);
		expect(fake.table("agentMandatePayment")[0]).toMatchObject({ status: "approved", approverUserId: GRANTOR });
	});
});

describe("the agent's and the merchant's routes", () => {
	it("needs the agent's token, and refuses a malformed payment", async () => {
		expect((await any(Authorize.POST)(send("POST", "/api/agent-mandates/authorize", JSON.stringify({ amountMinor: 1, currency: "USD", counterparty: "shop.example.com" })))).status).toBe(401);
		mocked(resolveAgentPrincipal).mockResolvedValue({ id: "ag_a", name: "procurement-bot", tenantId: "cfg_a", via: "agent_token" });
		expect((await any(Authorize.POST)(send("POST", "/api/agent-mandates/authorize", "{bad"))).status).toBe(400);
		expect((await any(Authorize.POST)(send("POST", "/api/agent-mandates/authorize", JSON.stringify({ amountMinor: 19.99, currency: "USD", counterparty: "shop.example.com" })))).status).toBe(400);
		const denied = await any(Authorize.POST)(send("POST", "/api/agent-mandates/authorize", JSON.stringify({ amountMinor: 100, currency: "USD", counterparty: "shop.example.com" })));
		expect(denied.status).toBe(200);
		expect(await denied.json()).toMatchObject({ outcome: "deny", reason: "mandate_none" });
	});

	it("hands a merchant one key by id and checks a proof without an account", async () => {
		as(role("analyst"));
		await give();
		mocked(resolveAgentPrincipal).mockResolvedValue({ id: "ag_a", name: "procurement-bot", tenantId: "cfg_a", via: "agent_token" });
		const paid = await (await any(Authorize.POST)(send("POST", "/api/agent-mandates/authorize", JSON.stringify({ amountMinor: 1999, currency: "USD", counterparty: "shop.example.com" })))).json();
		expect(paid.outcome).toBe("allow");

		expect((await any(Keys.GET)(send("GET", "/api/agent-mandates/keys"))).status).toBe(400);
		expect((await any(Keys.GET)(send("GET", "/api/agent-mandates/keys?kid=nope"))).status).toBe(404);
		const key = await (await any(Keys.GET)(send("GET", `/api/agent-mandates/keys?kid=${KEY.keyId}`))).json();
		expect(key.keys[0]).toMatchObject({ kty: "OKP", crv: "Ed25519", kid: KEY.keyId });

		expect((await any(Verify.POST)(send("POST", "/api/agent-mandates/verify", "{bad"))).status).toBe(400);
		expect((await any(Verify.POST)(send("POST", "/api/agent-mandates/verify", JSON.stringify({})))).status).toBe(400);
		const verified = await (await any(Verify.POST)(send("POST", "/api/agent-mandates/verify", JSON.stringify({ proof: paid.proof, counterparty: "shop.example.com" })))).json();
		expect(verified.data).toMatchObject({ valid: true, claims: { jti: paid.paymentId } });
	});
});
