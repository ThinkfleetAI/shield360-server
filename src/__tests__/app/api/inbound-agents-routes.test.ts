/**
 * @jest-environment node
 *
 * SHIELD: inbound agents — the routes.
 *
 * The SDK verifiers' routes (GET /api/inbound-agents/policy, POST
 * /api/inbound-agents/decisions) take a verified API key only, act on that
 * key's own environment and nothing else, are rate limited per key, refuse
 * malformed JSON, oversized batches and any bad field with a 400 (writing
 * nothing), and never keep a passport, a header, a body or a query string.
 * The console routes need agent_authorization.read; changing the policy needs
 * agent_authorization.manage and is audited; the export also needs the
 * evidence export permission and is audited with its count and whether it was
 * cut short. A key or a session of project A never reads or writes project B.
 */
import { createFakeDb } from "../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));

// Keys: "key-a" belongs to cfg_a, "key-b" to cfg_b. The real lookup is by the key's hash; here, by its text.
const KEYS: Record<string, { id: string; databaseConfigId: string; createdByUserId: string }> = {
	"key-a": { id: "apikey_a", databaseConfigId: "cfg_a", createdByUserId: "user_a" },
	"key-b": { id: "apikey_b", databaseConfigId: "cfg_b", createdByUserId: "user_b" },
};
jest.mock("@/helpers/server/api-key-binding", () => ({
	getVerifiedApiKey: jest.fn(async (request: Request) => {
		const auth = request.headers.get("authorization") || "";
		const bound = request.headers.get("x-database-config-id");
		const key = KEYS[auth.replace(/^Bearer /, "")];
		return key && bound === key.databaseConfigId ? key : undefined;
	}),
}));
const limiter = { allowed: true };
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({ consume: jest.fn(async () => ({ allowed: limiter.allowed, remaining: 0, resetMs: 30_000 })) }),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
const session = { tenant: "cfg_a" };
jest.mock("@/lib/platform/vault/external/request", () => ({ storeRequestTenant: jest.fn(async () => [null, session.tenant]) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Console from "@/app/api/inbound-agents/route";
import * as Decisions from "@/app/api/inbound-agents/decisions/route";
import * as Log from "@/app/api/inbound-agents/log/route";
import * as Export from "@/app/api/inbound-agents/log/export/route";
import * as Policy from "@/app/api/inbound-agents/policy/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { DEFAULT_INBOUND_POLICY, INBOUND_LIMITS } from "@/lib/platform/inbound-agents/types";
import { currentPrincipal } from "@/lib/rbac/permissions";

// The polyfilled Response lacks headers and text(); the routes need both.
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
	async text() {
		return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
	}
}
(globalThis as any).Response = FullResponse;

const any = (route: unknown) => route as any;
const READ = "agent_authorization.read";
const MANAGE = "agent_authorization.manage";
const EXPORT = "compliance.evidence.export";

function as(permissions: string[]) {
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
}

/** A request as middleware forwards it: a verified key carries its config binding. */
function keyed(path: string, key: string | null, init: { method?: string; body?: string; bind?: string } = {}) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (key) {
		headers.authorization = `Bearer ${key}`;
		headers["x-database-config-id"] = init.bind ?? KEYS[key]?.databaseConfigId ?? "cfg_x";
	}
	return new Request(`http://localhost${path}`, { method: init.method ?? "GET", headers, body: init.body });
}
const getPolicy = (key: string | null, bind?: string) => any(Policy).GET(keyed("/api/inbound-agents/policy", key, { bind }));
const report = (key: string | null, body: unknown, raw = false) =>
	any(Decisions).POST(keyed("/api/inbound-agents/decisions", key, { method: "POST", body: raw ? (body as string) : JSON.stringify(body) }));

const sessionGet = (path: string, handler: unknown) => any(handler).GET(new Request(`http://localhost${path}`), { params: {} });
const putPolicy = (body: unknown, raw = false) =>
	any(Console).PUT(new Request("http://localhost/api/inbound-agents", { method: "PUT", headers: { "content-type": "application/json" }, body: raw ? (body as string) : JSON.stringify(body) }), { params: {} });

const NOW = new Date();
const result = (patch: Record<string, unknown> = {}) => ({
	status: "verified",
	decision: "allow",
	blocked: false,
	agent: { id: "agent_1", name: "Booking agent", purpose: "books jobs" },
	operator: { id: "org_acme", name: "Acme", domain: "acme.com" },
	onBehalfOf: { id: "Zm9vYmFyYmF6cXV4MTIzNDU", domain: "acme.com" },
	scopes: ["jobs.read", "invoices.write"],
	issuer: "https://app.shield360.ai",
	passportId: "6f1d3c1e-8a7b-4c2d-9e0f-123456789abc",
	expiresAt: new Date(NOW.getTime() + 300_000).toISOString(),
	at: NOW.toISOString(),
	route: "/v1/jobs",
	method: "GET",
	receiver: "api.servflo.ai",
	...patch,
});

const rows = () => fake.table("inboundAgentDecision");

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	limiter.allowed = true;
	session.tenant = "cfg_a";
	as([READ]);
});

describe("GET /api/inbound-agents/policy (SDK)", () => {
	it("refuses a request without a verified key", async () => {
		expect((await getPolicy(null)).status).toBe(401);
		expect((await getPolicy("not-a-key")).status).toBe(401);
		// A real key whose binding names another environment is not believed.
		expect((await getPolicy("key-a", "cfg_b")).status).toBe(401);
	});

	it("answers the defaults, exactly in the policy shape, when none is set", async () => {
		const res = await getPolicy("key-a");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ mode: "observe", requireAgent: false, operators: [], requireOnBehalfOf: false, online: false, minAssurance: "none" });
		expect(await res.json()).toEqual(DEFAULT_INBOUND_POLICY);
		expect(res.headers.get("Cache-Control")).toBe("private, max-age=60");
	});

	it("serves the key's own environment's policy and never another's", async () => {
		as([READ, MANAGE]);
		const saved = { mode: "enforce", requireAgent: true, operators: ["acme.com"], requireOnBehalfOf: true, online: true, minAssurance: "named" };
		expect((await putPolicy(saved)).status).toBe(200);
		expect(await (await getPolicy("key-a")).json()).toEqual(saved);
		expect(await (await getPolicy("key-b")).json()).toEqual(DEFAULT_INBOUND_POLICY);
	});

	it("is rate limited per key", async () => {
		limiter.allowed = false;
		const res = await getPolicy("key-a");
		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("30");
	});
});

describe("POST /api/inbound-agents/decisions (SDK)", () => {
	it("refuses a request without a verified key and writes nothing", async () => {
		expect((await report(null, { decisions: [result()] })).status).toBe(401);
		expect((await report("key-a-forged", { decisions: [result()] })).status).toBe(401);
		expect(rows()).toHaveLength(0);
	});

	it("answers 400 to malformed JSON and to a body that is not a batch", async () => {
		expect((await report("key-a", "{not json", true)).status).toBe(400);
		expect((await report("key-a", { decisions: "x" })).status).toBe(400);
		expect((await report("key-a", { something: [] })).status).toBe(400);
		expect((await report("key-a", "null", true)).status).toBe(400);
		expect(rows()).toHaveLength(0);
	});

	it("takes at most 100 results in one report", async () => {
		const many = Array.from({ length: INBOUND_LIMITS.batch + 1 }, () => result());
		expect((await report("key-a", { decisions: many })).status).toBe(400);
		expect(rows()).toHaveLength(0);
		const res = await report("key-a", { decisions: many.slice(0, INBOUND_LIMITS.batch) });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ accepted: 100 });
	});

	it("reads a bare array and { results } the same way, and accepts an empty batch", async () => {
		expect(await (await report("key-a", [result()])).json()).toEqual({ accepted: 1 });
		expect(await (await report("key-a", { results: [result()] })).json()).toEqual({ accepted: 1 });
		expect(await (await report("key-a", { decisions: [] })).json()).toEqual({ accepted: 0 });
	});

	const long = (n: number) => "x".repeat(n);
	it.each([
		["a status it does not know", { status: "trusted" }],
		["a decision it does not know", { decision: "maybe" }],
		["blocked that is not a boolean", { blocked: "yes" }],
		["a block that was allowed", { blocked: true, decision: "allow" }],
		["an invalid passport allowed", { status: "invalid", decision: "allow" }],
		["a reason that is not a code", { reason: "Bad Thing!" }],
		["an agent without an id", { agent: { name: "x" } }],
		["an agent id with spaces", { agent: { id: "agent one" } }],
		["an over-long agent name", { agent: { id: "a1", name: long(INBOUND_LIMITS.name + 1) } }],
		["an over-long purpose", { agent: { id: "a1", purpose: long(INBOUND_LIMITS.purpose + 1) } }],
		["a control character in a name", { agent: { id: "a1", name: "bad\u0000name" } }],
		["an operator that is not an object", { operator: "acme" }],
		["an operator domain that is not a host", { operator: { id: "org", name: "x", domain: "not a domain" } }],
		["a pairwise id that is not base64url", { onBehalfOf: { id: "someone@example.com", domain: "example.com" } }],
		["scopes that are not a list", { scopes: "jobs.read" }],
		["a scope with spaces", { scopes: ["jobs read"] }],
		["too many scopes", { scopes: Array.from({ length: INBOUND_LIMITS.scopes + 1 }, (_, i) => `s${i}`) }],
		["an issuer that is not a URL", { issuer: "app.shield360.ai" }],
		["a passport id that is not an id", { passportId: "a b c" }],
		["an expiry that is not a date", { expiresAt: "tomorrow" }],
		["a time that is not a date", { at: "now" }],
		["a time in the future", { at: new Date(NOW.getTime() + 3_600_000).toISOString() }],
		["a time too long ago", { at: new Date(NOW.getTime() - (INBOUND_LIMITS.maxAgeDays + 1) * 86_400_000).toISOString() }],
		["a method that is not a verb", { method: "GET /x" }],
		["a receiver that is not a host", { receiver: "api servflo" }],
		["a route that is not text", { route: 42 }],
		["an assurance it does not know", { onBehalfOf: { id: "Zm9vYmFy", domain: null, assurance: "sworn" } }],
		["a mandate without an id", { onBehalfOf: { id: "Zm9vYmFy", domain: null, assurance: "delegated", mandate: { expiresAt: NOW.toISOString() } } }],
		["a mandate expiry that is not a date", { onBehalfOf: { id: "Zm9vYmFy", domain: null, mandate: { id: "m1", expiresAt: "soon" } } }],
		["an agent status it does not know", { agent: { id: "a1", status: "trusted" } }],
		["an over-long agent environment", { agent: { id: "a1", environment: long(65) } }],
		["an agent risk that is not text", { agent: { id: "a1", risk: 3 } }],
		["an agent owner that is not an object", { agent: { id: "a1", owner: "acme.com" } }],
		["an agent owner domain that is not a host", { agent: { id: "a1", owner: { domain: "not a host" } } }],
		["a review date that is not a date", { agent: { id: "a1", reviewedAt: "last week" } }],
	])("refuses the whole batch for %s", async (_label, patch) => {
		const res = await report("key-a", { decisions: [result(), result(patch)] });
		expect(res.status).toBe(400);
		expect((await res.json()).err).toMatch(/Result 1 is not valid/);
		expect(rows()).toHaveLength(0);
	});

	it("writes to the key's own environment, whatever the body says", async () => {
		const res = await report("key-b", { databaseConfigId: "cfg_a", decisions: [result({ databaseConfigId: "cfg_a", tenantId: "cfg_a" })] });
		expect(res.status).toBe(200);
		expect(rows()).toHaveLength(1);
		expect(rows()[0].databaseConfigId).toBe("cfg_b");
	});

	it("keeps the listed fields only: never a passport, a header, a body or a query string", async () => {
		const res = await report("key-a", {
			decisions: [
				result({
					passport: "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ4In0.c2ln",
					headers: { authorization: "Bearer secret" },
					body: { card: "4111" },
					route: "/v1/jobs?token=abc#frag",
					method: "post",
					receiver: "API.ServFlo.ai",
					operator: { id: "org_acme", name: "Acme", domain: "ACME.com" },
				}),
			],
		});
		expect(res.status).toBe(200);
		const row = rows()[0];
		const stored = JSON.stringify(row);
		expect(stored).not.toContain("eyJhbGciOiJFZERTQSJ9");
		expect(stored).not.toContain("secret");
		expect(stored).not.toContain("4111");
		expect(stored).not.toContain("token=abc");
		expect(row).toMatchObject({
			status: "verified",
			decision: "allow",
			blocked: false,
			agentId: "agent_1",
			agentName: "Booking agent",
			operatorId: "org_acme",
			operatorDomain: "acme.com",
			onBehalfOfId: "Zm9vYmFyYmF6cXV4MTIzNDU",
			scopes: ["jobs.read", "invoices.write"],
			issuer: "https://app.shield360.ai",
			route: "/v1/jobs",
			method: "POST",
			receiver: "api.servflo.ai",
		});
		expect(Object.keys(row)).not.toEqual(expect.arrayContaining(["passport"]));
		expect(row.checkedAt).toBeInstanceOf(Date);
	});

	it("takes at, route, method and receiver once on the body for every result", async () => {
		const at = new Date(NOW.getTime() - 60_000).toISOString();
		const one = result();
		for (const k of ["at", "route", "method", "receiver"]) delete (one as Record<string, unknown>)[k];
		expect((await report("key-a", { at, route: "/mcp", method: "POST", receiver: "https://mcp.servflo.ai", decisions: [one] })).status).toBe(200);
		expect(rows()[0]).toMatchObject({ route: "/mcp", method: "POST", receiver: "https://mcp.servflo.ai" });
		expect(rows()[0].checkedAt.toISOString()).toBe(at);
	});

	it("accepts exactly what the SDK verifier sends (null domains, its own reason codes, an origin as receiver)", async () => {
		const sdk = [
			result({ operator: { id: "org_acme", name: "Acme", domain: null }, onBehalfOf: { id: "Zm9vYmFyYmF6cXV4MTIzNDU", domain: null } }),
			result({ status: "verified", decision: "deny", blocked: false, reason: "issuer_unreachable" }),
			result({ status: "invalid", decision: "deny", blocked: true, reason: "replay_check_failed", receiver: "https://api.servflo.ai" }),
		];
		const res = await report("key-a", { decisions: sdk });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ accepted: 3 });
		expect(rows()[0]).toMatchObject({ operatorDomain: "", onBehalfOfDomain: "" });
		expect(rows()[2]).toMatchObject({ reason: "replay_check_failed", receiver: "https://api.servflo.ai" });
	});

	it("stores assurance, the mandate and what the issuer says about the agent, and still takes the old shape", async () => {
		const reviewed = new Date(NOW.getTime() - 10 * 86_400_000).toISOString();
		const mandateUntil = new Date(NOW.getTime() + 86_400_000).toISOString();
		const res = await report("key-a", {
			decisions: [
				result({
					reason: "mandate_revoked",
					decision: "deny",
					onBehalfOf: { id: "Zm9vYmFyYmF6cXV4MTIzNDU", domain: "acme.com", assurance: "delegated", mandate: { id: "mandate_1", expiresAt: mandateUntil } },
					agent: { id: "agent_1", name: "Booking agent", status: "enrolled", environment: "Production EU", risk: "high", owner: { domain: "Acme.com" }, reviewedAt: reviewed, enrolledAt: null },
				}),
				result({ reason: "assurance_too_low", decision: "deny", onBehalfOf: { id: "Zm9vYmFy", domain: null, assurance: "unverified" }, agent: { id: "agent_2", name: "Other", status: "not_enrolled", environment: null, risk: null, owner: { domain: null }, reviewedAt: null } }),
				result(),
			],
		});
		expect(res.status).toBe(200);
		expect(rows()[0]).toMatchObject({
			reason: "mandate_revoked",
			assurance: "delegated",
			mandateId: "mandate_1",
			agentStatus: "enrolled",
			agentEnvironment: "Production EU",
			agentRisk: "high",
			agentOwnerDomain: "acme.com",
			agentEnrolledAt: null,
		});
		expect(rows()[0].mandateExpiresAt.toISOString()).toBe(mandateUntil);
		expect(rows()[0].agentReviewedAt.toISOString()).toBe(reviewed);
		expect(rows()[1]).toMatchObject({ reason: "assurance_too_low", assurance: "unverified", agentStatus: "not_enrolled", agentEnvironment: "", agentRisk: "", agentOwnerDomain: "", mandateId: "" });
		// A result without the new fields is stored as before, with them empty.
		expect(rows()[2]).toMatchObject({ assurance: "", mandateId: "", mandateExpiresAt: null, agentStatus: "", agentReviewedAt: null });
	});

	it("stores how the caller was identified, and the Web Bot Auth signer and key", async () => {
		const signer = { id: "signer.example.com", name: "signer.example.com", domain: "signer.example.com" };
		const res = await report("key-a", {
			decisions: [
				result({ via: "web-bot-auth", agent: { id: signer.id, name: signer.name }, operator: signer, issuer: "https://signer.example.com", signature: { agent: "https://signer.example.com/keys.json?x=1", keyId: "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U" } }),
				result({ via: "passport" }),
				result({ status: "invalid", decision: "deny", blocked: false, reason: "bad_signature", via: "web-bot-auth", operator: signer }),
			],
		});
		expect(res.status).toBe(200);
		expect(rows()[0]).toMatchObject({ via: "web-bot-auth", signatureAgent: "https://signer.example.com/keys.json", signatureKeyId: "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U", operatorDomain: "signer.example.com" });
		expect(rows()[1]).toMatchObject({ via: "passport", signatureAgent: "", signatureKeyId: "" });
		expect(rows()[2]).toMatchObject({ via: "web-bot-auth", reason: "bad_signature", signatureAgent: "" });
	});

	it("refuses a bad via or signature, writing nothing", async () => {
		const bad = [
			result({ via: "cookie" }),
			result({ via: "passport", signature: { agent: "https://signer.example.com", keyId: "k" } }),
			result({ via: "web-bot-auth", signature: { agent: "http://signer.example.com", keyId: "k" } }),
			result({ via: "web-bot-auth", signature: { agent: "https://signer.example.com", keyId: "not a thumbprint" } }),
			result({ via: "web-bot-auth", signature: "https://signer.example.com" }),
		];
		for (const one of bad) expect((await report("key-a", { decisions: [result(), one] })).status).toBe(400);
		expect(rows()).toHaveLength(0);
	});

	it("records an absent passport with no agent", async () => {
		expect((await report("key-a", { decisions: [{ status: "absent", decision: "deny", blocked: true, reason: "absent", scopes: [], at: NOW.toISOString() }] })).status).toBe(200);
		expect(rows()[0]).toMatchObject({ status: "absent", decision: "deny", blocked: true, reason: "absent", agentId: "", operatorId: "" });
	});

	it("is rate limited per key", async () => {
		limiter.allowed = false;
		expect((await report("key-a", { decisions: [result()] })).status).toBe(429);
		expect(rows()).toHaveLength(0);
	});
});

describe("console routes", () => {
	it("refuse everything without agent_authorization.read", async () => {
		as(["metrics.read", EXPORT]);
		expect((await sessionGet("/api/inbound-agents", Console)).status).toBe(403);
		expect((await sessionGet("/api/inbound-agents/log", Log)).status).toBe(403);
		expect((await sessionGet("/api/inbound-agents/log/export", Export)).status).toBe(403);
	});

	it("show the policy (defaults first) with what the caller may do", async () => {
		const res = await sessionGet("/api/inbound-agents", Console);
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.policy).toEqual(DEFAULT_INBOUND_POLICY);
		expect(data.canManage).toBe(false);
		expect(data.canExport).toBe(false);
		expect(data.summary.total).toBe(0);
		expect(data.operators).toEqual([]);
	});

	it("change the policy only with agent_authorization.manage, and audit it", async () => {
		const policy = { mode: "enforce", requireAgent: true, operators: ["ACME.com", "org_partner", "acme.com"], requireOnBehalfOf: false, online: false };
		expect((await putPolicy(policy)).status).toBe(403);
		expect(fake.table("inboundAgentPolicy")).toHaveLength(0);
		as([READ, MANAGE]);
		const res = await putPolicy(policy);
		expect(res.status).toBe(200);
		expect((await res.json()).data.policy.operators).toEqual(["acme.com", "org_partner"]);
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "inbound_agents.policy.update",
				targetId: "cfg_a",
				metadata: expect.objectContaining({ before: DEFAULT_INBOUND_POLICY, after: expect.objectContaining({ mode: "enforce" }) }),
			})
		);
		expect(fake.table("inboundAgentPolicy")[0]).toMatchObject({ databaseConfigId: "cfg_a", updatedByUserId: "user_a" });
	});

	it.each([
		["malformed JSON", "{", true],
		["a mode it does not know", { ...DEFAULT_INBOUND_POLICY, mode: "block" }, false],
		["a switch that is not a boolean", { ...DEFAULT_INBOUND_POLICY, online: "yes" }, false],
		["a missing field", { mode: "observe", requireAgent: false, operators: [], online: false }, false],
		["a field it does not know", { ...DEFAULT_INBOUND_POLICY, databaseConfigId: "cfg_b" }, false],
		["operators that are not a list", { ...DEFAULT_INBOUND_POLICY, operators: "acme.com" }, false],
		["an operator that is neither a domain nor an id", { ...DEFAULT_INBOUND_POLICY, operators: ["not valid!"] }, false],
		["a least assurance it does not know", { ...DEFAULT_INBOUND_POLICY, minAssurance: "high" }, false],
		["too many operators", { ...DEFAULT_INBOUND_POLICY, operators: Array.from({ length: INBOUND_LIMITS.operators + 1 }, (_, i) => `org_${i}`) }, false],
	])("answer 400 to %s when saving the policy", async (_label, body, raw) => {
		as([READ, MANAGE]);
		expect((await putPolicy(body, raw as boolean)).status).toBe(400);
		expect(fake.table("inboundAgentPolicy")).toHaveLength(0);
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	async function seed() {
		await report("key-a", {
			decisions: [
				result({ onBehalfOf: { id: "Zm9vYmFyYmF6cXV4MTIzNDU", domain: "acme.com", assurance: "delegated" } }),
				result({ decision: "deny", blocked: true, reason: "operator_not_allowed", operator: { id: "org_other", name: "Other", domain: null }, agent: { id: "agent_2", name: "Scraper" } }),
				result({ status: "invalid", decision: "deny", reason: "expired" }),
			],
		});
		await report("key-b", { decisions: [result({ agent: { id: "agent_b", name: "Project B agent" }, operator: { id: "org_b", name: "B only", domain: "b.example" } })] });
	}

	it("list the log with filters, only for the caller's environment", async () => {
		await seed();
		const all = (await (await sessionGet("/api/inbound-agents/log", Log)).json()).data;
		expect(all.total).toBe(3);
		expect(all.records.map((r: { agentName: string }) => r.agentName)).not.toContain("Project B agent");
		expect(all.operators.map((o: { id: string }) => o.id).sort()).toEqual(["org_acme", "org_other"]);
		expect(all.agents.map((a: { id: string }) => a.id).sort()).toEqual(["agent_1", "agent_2"]);
		expect((await (await sessionGet("/api/inbound-agents/log?decision=deny", Log)).json()).data.total).toBe(2);
		expect((await (await sessionGet("/api/inbound-agents/log?status=invalid", Log)).json()).data.total).toBe(1);
		expect((await (await sessionGet("/api/inbound-agents/log?operator=org_other", Log)).json()).data.total).toBe(1);
		expect((await (await sessionGet("/api/inbound-agents/log?agent=agent_2", Log)).json()).data.total).toBe(1);
		const delegated = (await (await sessionGet("/api/inbound-agents/log?assurance=delegated", Log)).json()).data;
		expect(delegated.total).toBe(1);
		expect(delegated.records[0].assurance).toBe("delegated");
		// Project B's operator, asked for by name from project A, finds nothing.
		expect((await (await sessionGet("/api/inbound-agents/log?operator=org_b", Log)).json()).data.total).toBe(0);
		session.tenant = "cfg_b";
		expect((await (await sessionGet("/api/inbound-agents/log", Log)).json()).data.total).toBe(1);
	});

	it("summarize the period and the operators seen with counts and last seen", async () => {
		await seed();
		const { data } = await (await sessionGet("/api/inbound-agents", Console)).json();
		expect(data.summary).toEqual({ total: 3, verified: 2, absent: 0, invalid: 1, denied: 2, blocked: 1 });
		const acme = data.operators.find((o: { id: string }) => o.id === "org_acme");
		expect(acme).toMatchObject({ name: "Acme", domain: "acme.com", checks: 2, denied: 1, assurance: { delegated: 1, named: 0, unverified: 0 } });
		expect(typeof acme.lastSeenAt).toBe("string");
		expect(data.operators.map((o: { id: string }) => o.id)).not.toContain("org_b");
	});

	it.each([["?status=trusted"], ["?decision=maybe"], ["?assurance=none"], ["?operator=a%20b"], ["?from=yesterday"], ["?from=2026-10-02T00:00:00Z&to=2026-10-01T00:00:00Z"], ["?page=0"], ["?pageSize=1000"], ["?format=xml"]])(
		"answer 400 to the filter %s",
		async (qs) => {
			as([READ, EXPORT]);
			expect((await sessionGet(`/api/inbound-agents/log${qs}`, Log)).status).toBe(400);
			expect((await sessionGet(`/api/inbound-agents/log/export${qs}`, Export)).status).toBe(400);
			expect(recordAuditEvent).not.toHaveBeenCalled();
		}
	);
});

describe("export", () => {
	it("needs the evidence export permission as well as read", async () => {
		expect((await sessionGet("/api/inbound-agents/log/export", Export)).status).toBe(403);
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("exports the caller's environment as CSV and JSON, audited with filters and count", async () => {
		as([READ, EXPORT]);
		await report("key-a", { decisions: [result(), result({ decision: "deny", reason: "operator_not_allowed", agent: { id: "agent_2", name: "=cmd|calc" } })] });
		await report("key-b", { decisions: [result({ agent: { id: "agent_b", name: "Project B agent" } })] });
		const csv = await sessionGet("/api/inbound-agents/log/export?format=csv", Export);
		expect(csv.status).toBe(200);
		expect(csv.headers.get("X-Shield360-Truncated")).toBe("false");
		const text = await csv.text();
		expect(text.split("\n")[0]).toBe(
			"id,checked_at,status,decision,blocked,reason,agent_id,agent,operator_id,operator,operator_domain,on_behalf_of_id,on_behalf_of_domain,scopes,assurance,mandate_id,mandate_expires_at,agent_status,agent_environment,agent_risk,agent_owner_domain,agent_reviewed_at,agent_enrolled_at,issuer,passport_id,via,signature_agent,signature_key_id,expires_at,method,route,receiver"
		);
		expect(text).not.toContain("Project B agent");
		// A formula is defused.
		expect(text).toContain("'=cmd|calc");
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "inbound_agents.decisions.export", category: "access", targetId: "cfg_a", metadata: expect.objectContaining({ format: "csv", records: 2, truncated: false }) })
		);

		const json = await (await sessionGet("/api/inbound-agents/log/export?format=json&decision=deny", Export)).text();
		const body = JSON.parse(json);
		expect(body).toMatchObject({ count: 1, truncated: false, filters: { decision: "deny" } });
		expect(body.records[0]).toMatchObject({ agent_id: "agent_2", decision: "deny", reason: "operator_not_allowed" });
	});

	it("is cut short at the limit and says so, in the answer and the audit log", async () => {
		as([READ, EXPORT]);
		const base = { databaseConfigId: "cfg_a", status: "verified", decision: "allow", blocked: false, reason: "", agentId: "a", agentName: "A", operatorId: "o", operatorName: "O", operatorDomain: "", onBehalfOfId: "", onBehalfOfDomain: "", scopes: [], issuer: "", passportId: "", expiresAt: null, route: "", method: "", receiver: "" };
		const many = Array.from({ length: INBOUND_LIMITS.exportRecords + 1 }, (_, i) => ({ ...base, id: `row_${String(i).padStart(6, "0")}`, checkedAt: new Date(NOW.getTime() - i * 1000), createdAt: NOW }));
		fake.tables.inboundAgentDecision = many;
		const res = await sessionGet("/api/inbound-agents/log/export?format=json", Export);
		expect(res.headers.get("X-Shield360-Truncated")).toBe("true");
		const body = JSON.parse(await res.text());
		expect(body.count).toBe(INBOUND_LIMITS.exportRecords);
		expect(body.truncated).toBe(true);
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ records: INBOUND_LIMITS.exportRecords, truncated: true }) }));
	});
});

describe("middleware", () => {
	it("lets an API key reach the SDK routes and nothing else of inbound agents", () => {
		const { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN } = jest.requireActual("@/constants/route");
		const keyed = (path: string) => ALLOWED_SHIELD360_ROUTES_WITH_TOKEN.includes(path) || ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((p: string) => path.startsWith(p));
		expect(keyed("/api/inbound-agents/policy")).toBe(true);
		expect(keyed("/api/inbound-agents/decisions")).toBe(true);
		for (const path of ["/api/inbound-agents", "/api/inbound-agents/log", "/api/inbound-agents/log/export"]) expect(keyed(path)).toBe(false);
		// None is public.
		expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN.filter((p: string) => p.startsWith("/api/inbound-agents"))).toEqual([]);
	});
});
