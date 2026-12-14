/**
 * @jest-environment node
 *
 * SHIELD: identity-aware access routes (app/api/security/identity-providers).
 *
 *   - Reads need collector.read; changes need collector.manage (the route)
 *     and policies.manage (rulesCaller), in the caller's own environment.
 *   - Malformed JSON and bad input are 400s.
 *   - Discovery is SSRF-safe: https only, private and metadata addresses
 *     refused after DNS, the issuer must match exactly.
 *   - A client secret is stored encrypted and never returned; a new issuer
 *     needs it again.
 *   - A provider a rule in force names cannot be removed; a rule set naming
 *     an unknown provider is refused.
 *   - The device policy serves edgeAuth to Edge only, with the secrets.
 */

const { model } = require("../../../fixtures/alerts-db.js");

process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "test-vault-key-for-identity-providers";

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["edgeIdentityProvider", "edgeAuthKeys", "securityRuleSetVersion", "auditEvent", "user", "policyChangeControl", "pendingPolicyChange", "edgeSettings", "raspSetting", "raspCustomRule", "raspEnvironmentDefaults", "responseRule", "edgeInstance", "collectorDevice", "edgeNetworkFirewallSettings"]) {
		mockDb[name] = model(name, {
			defaults: () => ({ createdAt: new Date(), updatedAt: new Date(), rotatedAt: new Date() }),
			prefix: "cidp",
			unique: name === "edgeIdentityProvider" ? [["databaseConfigId", "slug"]] : name === "edgeAuthKeys" ? [["databaseConfigId"]] : name === "securityRuleSetVersion" ? [["databaseConfigId", "version"]] : [],
		});
	}
	mockDb.edgeAuthKeys.findUnique = async ({ where }: any) => mockDb.edgeAuthKeys.rows.find((r: any) => r.databaseConfigId === where.databaseConfigId) ?? null;
	mockDb.edgeAuthKeys.update = async ({ where, data }: any) => {
		const row = mockDb.edgeAuthKeys.rows.find((r: any) => r.databaseConfigId === where.databaseConfigId);
		Object.assign(row, data);
		return row;
	};
	mockDb.auditEvent.findMany = async () => [];
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id as string] ?? null,
	};
	mockDb.$transaction = async (fn: (tx: unknown) => unknown) => fn(mockDb);
	mockDb.$queryRaw = async () => [];
	mockDb.responseAction = model("responseAction", { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
const requirePermission = jest.fn();
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (permission: string, handler: (r: Request, c: unknown) => Promise<Response>) => async (r: Request, c: unknown) => {
		const denied = await requirePermission(permission, r);
		return denied ?? handler(r, c);
	},
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
const principal = { kind: "user", userId: "user_admin", organisationId: "org_a", roleKey: "admin", permissions: ["*"] as string[] };
const mockPermissions = { currentPrincipal: jest.fn(async () => principal), allows: jest.fn((grants: string[], wanted: string) => grants.includes("*") || grants.includes(wanted)) };
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => (mockPermissions.currentPrincipal as any)(...a),
	allows: (...a: unknown[]) => (mockPermissions.allows as any)(...a),
	allowsOrganisationWide: (p: { permissions: string[] }, w: string) => (mockPermissions.allows as any)(p.permissions, w),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async () => "org_a"),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [], err: null })) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: async () => ({ table: "otel_traces", where: "1 = 1" }), queryScopedTracesSql: jest.fn(async () => ({ data: [], err: null })) }));
jest.mock("@/lib/security/runtime-events/read", () => ({ readEdgeAppActivity: jest.fn(async () => []) }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn(async () => ({ settings: { maskPii: true, keepKinds: [] } })) }));

// DNS and the network, both under the test's control.
const mockLookup = jest.fn(async (_host: string) => [{ address: "93.184.216.34" }]);
jest.mock("dns", () => ({ promises: { lookup: (host: string) => mockLookup(host) } }));
const ISSUER = "https://acme.okta.com/oauth2/default";
const discoveryDoc = (issuer = ISSUER) => ({
	issuer,
	authorization_endpoint: `${issuer}/v1/authorize`,
	token_endpoint: `${issuer}/v1/token`,
	jwks_uri: `${issuer}/v1/keys`,
	response_types_supported: ["code"],
	code_challenge_methods_supported: ["S256"],
});
/** A fetch answer as safe-fetch reads it (the test environment's Response has no `ok`). */
const answer = (status: number, body: string, headers: Record<string, string> = { "content-type": "application/json" }) =>
	({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), body: null, text: async () => body, json: async () => JSON.parse(body) }) as unknown as Response;
const serveDiscovery = async (url: string, _init?: unknown) => answer(200, JSON.stringify(discoveryDoc(url.replace("/.well-known/openid-configuration", ""))));
const mockFetch = jest.fn(serveDiscovery);

import * as Root from "@/app/api/security/identity-providers/route";
import * as One from "@/app/api/security/identity-providers/[id]/route";
import * as Keys from "@/app/api/security/identity-providers/keys/route";
import * as Rules from "@/app/api/security/rules/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { discoverIssuer } from "@/lib/security/identity-providers/discovery";
import { edgeAuthPolicy } from "@/lib/security/rules/edge-auth";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/security/identity-providers";
type Handler = (r: Request, c: unknown) => Promise<Response>;
const req = (method: string, path = "", body?: unknown) =>
	new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const call = (h: unknown, r: Request, params: Record<string, string> = {}) => (h as Handler)(r, { params });

const OKTA = { slug: "okta", name: "Okta", preset: "okta", issuer: ISSUER, clientId: "0oa-client", clientSecret: "super-secret-value" };

beforeEach(() => {
	resetDb();
	jest.clearAllMocks();
	requirePermission.mockResolvedValue(null);
	principal.permissions = ["*"];
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_a" }]);
	mockFetch.mockImplementation(serveDiscovery);
	global.fetch = mockFetch as unknown as typeof fetch;
	mockLookup.mockImplementation(async () => [{ address: "93.184.216.34" }]);
});

describe("authorization", () => {
	it("reads with collector.read and changes with collector.manage and policies.manage", async () => {
		await call(Root.GET, req("GET"));
		expect(requirePermission).toHaveBeenLastCalledWith("collector.read", expect.anything());
		await call(Root.POST, req("POST", "", OKTA));
		expect(requirePermission).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		await call(Keys.POST, req("POST", "/keys", { rotate: "signing" }));
		expect(requirePermission).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		principal.permissions = ["collector.read", "collector.manage"];
		expect((await call(Root.POST, req("POST", "", { ...OKTA, slug: "okta2" }))).status).toBe(403);
	});

	it("refuses an environment of another organization", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_b" }]);
		expect((await call(Root.GET, req("GET"))).status).toBe(403);
		expect((await call(Root.POST, req("POST", "", OKTA))).status).toBe(403);
		expect(mockDb.edgeIdentityProvider.rows).toHaveLength(0);
	});

	it("a refusal by the permission check stops the request before anything changes", async () => {
		requirePermission.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call(Root.POST, req("POST", "", OKTA))).status).toBe(403);
		expect(mockFetch).not.toHaveBeenCalled();
		expect(mockDb.edgeIdentityProvider.rows).toHaveLength(0);
	});
});

describe("input", () => {
	it("400 on malformed JSON and bad fields", async () => {
		expect((await call(Root.POST, req("POST", "", "{nope"))).status).toBe(400);
		for (const bad of [{ ...OKTA, slug: "Bad Slug" }, { ...OKTA, issuer: "http://acme.okta.com" }, { ...OKTA, issuer: "https://user:pw@acme.okta.com" }, { ...OKTA, issuer: "https://<org>.okta.com" }, { ...OKTA, clientId: "" }, { ...OKTA, scopes: ["has space"] }, { ...OKTA, preset: "saml" }]) {
			const res = await call(Root.POST, req("POST", "", bad));
			expect(res.status).toBe(400);
		}
		expect((await call(Keys.POST, req("POST", "/keys", { rotate: "everything" }))).status).toBe(400);
		expect((await call(One.PATCH, req("PATCH", "/x", {}), { id: "../etc" })).status).toBe(400);
		expect(mockDb.edgeIdentityProvider.rows).toHaveLength(0);
	});
});

describe("discovery is SSRF-safe", () => {
	it("refuses a name that resolves to a private or metadata address", async () => {
		for (const address of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "fd00::1"]) {
			mockLookup.mockImplementation(async () => [{ address }]);
			const res = await call(Root.POST, req("POST", "", OKTA));
			expect(res.status).toBe(400);
			expect((await res.json()).problem).toBe("discovery_blocked");
		}
		expect(mockFetch).not.toHaveBeenCalled();
		expect(mockDb.edgeIdentityProvider.rows).toHaveLength(0);
	});

	it("re-checks a redirect", async () => {
		const fetchImpl = jest.fn(async () => answer(302, "", { location: "https://internal.example/x" }));
		const lookup = jest.fn(async (host: string) => [{ address: host === "internal.example" ? "10.1.2.3" : "93.184.216.34" }]);
		expect(await discoverIssuer(ISSUER, { fetchImpl: fetchImpl as unknown as typeof fetch, lookup })).toEqual({ ok: false, problem: "blocked" });
	});

	it("needs the exact issuer, https endpoints and the code flow", async () => {
		const doc = (d: Record<string, unknown>) => (async () => answer(200, JSON.stringify(d))) as unknown as typeof fetch;
		const lookup = async () => [{ address: "93.184.216.34" }];
		expect(await discoverIssuer(ISSUER, { fetchImpl: doc({ ...discoveryDoc(), issuer: "https://evil.example" }), lookup })).toEqual({ ok: false, problem: "issuer_mismatch" });
		expect(await discoverIssuer(ISSUER, { fetchImpl: doc({ ...discoveryDoc(), token_endpoint: "http://acme.okta.com/token" }), lookup })).toEqual({ ok: false, problem: "endpoints" });
		expect(await discoverIssuer(ISSUER, { fetchImpl: doc({ ...discoveryDoc(), response_types_supported: ["id_token"] }), lookup })).toEqual({ ok: false, problem: "no_code_flow" });
		const ok = await discoverIssuer(ISSUER, { fetchImpl: doc(discoveryDoc()), lookup });
		expect(ok).toMatchObject({ ok: true, discovery: { jwksUri: `${ISSUER}/v1/keys`, pkceS256: true } });
	});
});

describe("secrets", () => {
	it("stores the client secret encrypted and never returns it", async () => {
		const created = await call(Root.POST, req("POST", "", OKTA));
		expect(created.status).toBe(201);
		const text = await created.text();
		expect(text).not.toContain("super-secret-value");
		expect(JSON.parse(text).provider).toMatchObject({ slug: "okta", hasClientSecret: true, discovery: { pkceS256: true } });
		const row = mockDb.edgeIdentityProvider.rows[0];
		expect(row.clientSecretEncrypted).toMatch(/^enc:v1:/);
		expect(row.clientSecretEncrypted).not.toContain("super-secret-value");
		const list = await (await call(Root.GET, req("GET"))).text();
		expect(list).not.toContain("super-secret-value");
		expect(list).not.toContain("enc:v1");
		expect(JSON.parse(list).paths.callback).toBe("/.shield360/auth/callback");
		// A duplicate slug is a 409.
		expect((await call(Root.POST, req("POST", "", OKTA))).status).toBe(409);
	});

	it("a new issuer needs the secret again", async () => {
		await call(Root.POST, req("POST", "", OKTA));
		const id = mockDb.edgeIdentityProvider.rows[0].id;
		const moved = await call(One.PATCH, req("PATCH", `/${id}`, { issuer: "https://other.okta.com" }), { id });
		expect(moved.status).toBe(400);
		expect((await moved.json()).problem).toBe("client_secret");
		const ok = await call(One.PATCH, req("PATCH", `/${id}`, { issuer: "https://other.okta.com", clientSecret: "new-secret" }), { id });
		expect(ok.status).toBe(200);
		expect(await ok.text()).not.toContain("new-secret");
		// The name alone changes without touching the secret or the issuer.
		const renamed = await call(One.PATCH, req("PATCH", `/${id}`, { name: "Okta (prod)" }), { id });
		expect((await renamed.json()).provider).toMatchObject({ name: "Okta (prod)", hasClientSecret: true });
	});

	it("does not find another environment's provider", async () => {
		await call(Root.POST, req("POST", "", OKTA));
		const id = mockDb.edgeIdentityProvider.rows[0].id;
		mockDb.edgeIdentityProvider.rows[0].databaseConfigId = "db_other";
		expect((await call(One.PATCH, req("PATCH", `/${id}`, { name: "x" }), { id })).status).toBe(404);
		expect((await call(One.DELETE, req("DELETE", `/${id}`), { id })).status).toBe(404);
	});
});

describe("rules and the Edge policy", () => {
	const REQUIRE = { id: "signin", name: "Sign in", threat: { kind: "any_request" }, action: { type: "require_sign_in", signIn: { providers: ["okta"] } } };

	it("refuses rules naming a provider that is not set up, and a provider in use cannot be removed", async () => {
		const refused = await call(Rules.PUT, new Request("https://app.shield360.ai/api/security/rules", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ rules: [REQUIRE] }) }));
		expect(refused.status).toBe(400);
		expect((await refused.json()).problem).toBe("sign_in");
		await call(Root.POST, req("POST", "", OKTA));
		const saved = await call(Rules.PUT, new Request("https://app.shield360.ai/api/security/rules", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ rules: [REQUIRE] }) }));
		expect(saved.status).toBe(200);
		const id = mockDb.edgeIdentityProvider.rows[0].id;
		const del = await call(One.DELETE, req("DELETE", `/${id}`), { id });
		expect(del.status).toBe(409);
		expect(mockDb.edgeIdentityProvider.rows).toHaveLength(1);
	});

	it("builds the Edge section with the decrypted secret and makes the keys once", async () => {
		await call(Root.POST, req("POST", "", OKTA));
		await call(Rules.PUT, new Request("https://app.shield360.ai/api/security/rules", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ rules: [REQUIRE] }) }));
		const section = await edgeAuthPolicy("db_a", null);
		expect(section?.secrets.providers).toEqual({ okta: "super-secret-value" });
		expect(section?.providers[0]).toMatchObject({ id: "okta", issuer: ISSUER, clientId: "0oa-client" });
		expect(section?.identity).toBe("pseudonym");
		expect(mockDb.edgeAuthKeys.rows).toHaveLength(1);
		const stored = mockDb.edgeAuthKeys.rows[0];
		expect(stored.sessionKeyEncrypted).toMatch(/^enc:v1:/);
		expect(stored.assertionKeyEncrypted).toMatch(/^enc:v1:/);
		const again = await edgeAuthPolicy("db_a", null);
		expect(again?.version).toBe(section?.version);
		// The console shows the public key only.
		const list = await (await call(Root.GET, req("GET"))).json();
		expect(list.assertionKeys).toHaveLength(1);
		expect(list.assertionKeys[0]).toMatchObject({ kty: "EC", crv: "P-256", alg: "ES256" });
		expect(list.assertionKeys[0].d).toBeUndefined();
		// Rotating the signing key keeps the old public key published and changes the version.
		const rotated = await (await call(Keys.POST, req("POST", "/keys", { rotate: "signing" }))).json();
		expect(rotated.assertionKeys).toHaveLength(2);
		expect((await edgeAuthPolicy("db_a", null))?.version).not.toBe(section?.version);
	});

	it("has no section without sign-in rules", async () => {
		expect(await edgeAuthPolicy("db_a", null)).toBeUndefined();
		expect(mockDb.edgeAuthKeys.rows).toHaveLength(0);
	});
});

describe("Edge instances that cannot enforce sign-in", () => {
	const REQUIRE = { id: "signin", name: "Sign in", threat: { kind: "any_request" }, action: { type: "require_sign_in", signIn: { providers: ["okta"] } } };
	const put = (body: Record<string, unknown>) => call(Rules.PUT, new Request("https://app.shield360.ai/api/security/rules", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
	const instance = (id: string, over: Record<string, unknown>) => {
		mockDb.collectorDevice.rows.push({ id: `dev_${id}`, databaseConfigId: "db_a", revokedAt: null });
		mockDb.edgeInstance.rows.push({ id, databaseConfigId: "db_a", deviceId: `dev_${id}`, name: id, version: "1.1.0", health: "ok", policyVersion: "", edition: "commercial", capabilities: ["auth_proxy"], routes: [{ name: "web", ai: false }], counters: {}, enrolledAt: new Date(), lastHeartbeatAt: new Date(), ...over });
	};

	it("refuses the save with the instances and what to do, and saves once acknowledged", async () => {
		await call(Root.POST, req("POST", "", OKTA));
		instance("edge-ok", {});
		instance("edge-old", { version: "1.0.12", edition: "", capabilities: [] });
		instance("edge-community", { edition: "community", capabilities: [] });
		const refused = await put({ rules: [REQUIRE] });
		expect(refused.status).toBe(409);
		const body = await refused.json();
		expect(body.code).toBe("edge_cannot_enforce_sign_in");
		expect(body.instances.map((i: { name: string; reason: string }) => [i.name, i.reason]).sort()).toEqual([
			["edge-community", "community"],
			["edge-old", "old_version"],
		]);
		expect(body.digest).toMatch(/^[0-9a-f]{64}$/);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
		// A wrong acknowledgement is no acknowledgement.
		expect((await put({ rules: [REQUIRE], acknowledgeSignInGaps: "0".repeat(64) })).status).toBe(409);
		const saved = await put({ rules: [REQUIRE], acknowledgeSignInGaps: body.digest });
		expect(saved.status).toBe(200);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(1);
		const { writeAuditEvent } = jest.requireMock("@/lib/audit/record") as { writeAuditEvent: jest.Mock };
		const audit = writeAuditEvent.mock.calls.map((c) => c[0]).find((e: { action?: string }) => e?.action === "security_rules.update");
		expect(JSON.stringify(audit)).toContain("signInGapsAcknowledged");
		// The page keeps warning, with the rule marked NOT ENFORCED, recomputed from the heartbeats.
		const view = await (await call(Rules.GET, new Request("https://app.shield360.ai/api/security/rules"))).json();
		expect(view.signInGaps).toHaveLength(1);
		expect(view.signInGaps[0].instances).toHaveLength(2);
		expect(view.compiled[0].edge.notes).toContainEqual({ code: "edge_not_enforced_instances", detail: "2" });
		// Both instances upgraded and licensed: the warning goes away.
		for (const row of mockDb.edgeInstance.rows) Object.assign(row, { edition: "commercial", capabilities: ["auth_proxy"] });
		const after = await (await call(Rules.GET, new Request("https://app.shield360.ai/api/security/rules"))).json();
		expect(after.signInGaps).toEqual([]);
	});

	it("saves without asking when every instance enforces sign-in", async () => {
		await call(Root.POST, req("POST", "", OKTA));
		instance("edge-ok", {});
		instance("edge-gone", { version: "1.0.1", edition: "", capabilities: [], lastHeartbeatAt: new Date(Date.now() - 86_400_000) });
		expect((await put({ rules: [REQUIRE] })).status).toBe(200);
	});
});
