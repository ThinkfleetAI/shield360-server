/**
 * @jest-environment node
 *
 * SHIELD: agent request signing — the routes.
 *
 * The SDK routes (GET /api/agent-signing/sdk/signer, POST
 * /api/agent-signing/sdk/keys) take a verified API key only and act on its own
 * environment; a key's directory signature is checked before anything is
 * stored; a revoked key stays revoked. The public directory lists only
 * published keys with their signatures and nothing else. The console needs
 * agent_authorization.read to look and .manage to name the signer or revoke a
 * key, both audited, and never reaches another environment's keys.
 */
import { generateKeyPairSync, sign, type KeyObject } from "crypto";
import { createFakeDb } from "../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));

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

import * as Console from "@/app/api/agent-signing/route";
import * as Directory from "@/app/api/agent-signing/directory/[name]/route";
import * as Revoke from "@/app/api/agent-signing/keys/[id]/route";
import * as SdkKeys from "@/app/api/agent-signing/sdk/keys/route";
import * as SdkSigner from "@/app/api/agent-signing/sdk/signer/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { jwkThumbprint } from "@/lib/platform/agent-signing/directory";
import { currentPrincipal } from "@/lib/rbac/permissions";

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
const DOMAIN = "agents.shield360.test";

function as(permissions: string[]) {
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
}

function keyed(path: string, key: string | null, init: { method?: string; body?: string } = {}) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (key) {
		headers.authorization = `Bearer ${key}`;
		headers["x-database-config-id"] = KEYS[key]?.databaseConfigId ?? "cfg_x";
	}
	return new Request(`http://localhost${path}`, { method: init.method ?? "GET", headers, body: init.body });
}

type AgentKey = { privateKey: KeyObject; x: string; keyId: string };
function agentKey(): AgentKey {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	const x = (publicKey.export({ format: "jwk" }) as { x: string }).x;
	return { privateKey, x, keyId: jwkThumbprint(x) };
}

/** The directory signature an SDK makes, its signature base written out by hand. */
function directorySignature(k: AgentKey, authority: string, created: number, expires: number) {
	const base = `"@authority";req: ${authority}\n"@signature-params": ("@authority";req);created=${created};expires=${expires};keyid="${k.keyId}";alg="ed25519";tag="http-message-signatures-directory"`;
	return { created, expires, signature: sign(null, Buffer.from(base), k.privateKey).toString("base64") };
}

const nowS = () => Math.floor(Date.now() / 1000);
const register = (key: string | null, k: AgentKey, opts: { authority?: string; created?: number; expires?: number; label?: string } = {}) => {
	const created = opts.created ?? nowS();
	const body = { publicKey: k.x, label: opts.label ?? "worker-1", directorySignature: directorySignature(k, opts.authority ?? `acme.${DOMAIN}`, created, opts.expires ?? created + 2 * 86_400) };
	return any(SdkKeys).POST(keyed("/api/agent-signing/sdk/keys", key, { method: "POST", body: JSON.stringify(body) }));
};
const putName = (name: unknown) =>
	any(Console).PUT(new Request("http://localhost/api/agent-signing", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }), { params: {} });
const consoleGet = () => any(Console).GET(new Request("http://localhost/api/agent-signing"), { params: {} });
const directory = (name: string) => any(Directory).GET(new Request(`http://localhost/api/agent-signing/directory/${name}`), { params: { name } });
const revoke = (id: string) => any(Revoke).DELETE(new Request(`http://localhost/api/agent-signing/keys/${id}`, { method: "DELETE" }), { params: { id } });

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	limiter.allowed = true;
	session.tenant = "cfg_a";
	process.env.SHIELD360_AGENT_SIGNER_DOMAIN = DOMAIN;
	as([READ, MANAGE]);
});

describe("console: the signer name", () => {
	it("sets and renames the signer with manage, audited", async () => {
		expect((await putName("Acme")).status).toBe(200);
		expect(fake.table("agentSigner")[0]).toMatchObject({ databaseConfigId: "cfg_a", name: "acme", updatedByUserId: "user_a" });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "agent_signing.signer.update", metadata: expect.objectContaining({ before: null, after: "acme" }) }));
		expect((await putName("acme-labs")).status).toBe(200);
		expect(fake.table("agentSigner")).toHaveLength(1);
		const view = (await (await consoleGet()).json()).data;
		expect(view.signer).toMatchObject({ name: "acme-labs", directoryUrl: `https://acme-labs.${DOMAIN}/.well-known/http-message-signatures-directory` });
	});

	it("refuses bad, reserved and taken names", async () => {
		for (const bad of ["ab", "-acme", "acme-", "ac--me", "acme.co", "a".repeat(41), 7, null]) expect((await putName(bad)).status).toBe(400);
		expect((await putName("shield360")).status).toBe(400);
		fake.tables.agentSigner = [{ id: "s_b", databaseConfigId: "cfg_b", name: "acme", createdAt: new Date(), updatedAt: new Date() }];
		expect((await putName("acme")).status).toBe(409);
	});

	it("needs manage to change it, and only reads with read", async () => {
		as([READ]);
		expect((await putName("acme")).status).toBe(403);
		expect((await consoleGet()).status).toBe(200);
		expect(fake.table("agentSigner")).toHaveLength(0);
	});

	it("says when request signing is not set up on this server", async () => {
		delete process.env.SHIELD360_AGENT_SIGNER_DOMAIN;
		const view = (await (await consoleGet()).json()).data;
		expect(view).toMatchObject({ available: false, domain: null });
		expect((await any(SdkSigner).GET(keyed("/api/agent-signing/sdk/signer", "key-a"))).status).toBe(409);
	});
});

describe("SDK: the signer and key registration", () => {
	beforeEach(async () => {
		await putName("acme");
	});

	it("tells a key's SDK where its directory is, and nothing without a verified key", async () => {
		const res = await any(SdkSigner).GET(keyed("/api/agent-signing/sdk/signer", "key-a"));
		expect(await res.json()).toMatchObject({ authority: `acme.${DOMAIN}`, signatureAgent: `https://acme.${DOMAIN}/.well-known/http-message-signatures-directory`, refreshAfterSeconds: 21_600 });
		expect((await any(SdkSigner).GET(keyed("/api/agent-signing/sdk/signer", null))).status).toBe(401);
		// Environment B has no signer name.
		expect((await any(SdkSigner).GET(keyed("/api/agent-signing/sdk/signer", "key-b"))).status).toBe(409);
	});

	it("registers a key whose directory signature checks out, then refreshes it", async () => {
		const k = agentKey();
		const res = await register("key-a", k);
		expect(res.status).toBe(201);
		expect(await res.json()).toMatchObject({ keyId: k.keyId, signatureAgent: `https://acme.${DOMAIN}/.well-known/http-message-signatures-directory` });
		expect(fake.table("agentSigningKey")[0]).toMatchObject({ databaseConfigId: "cfg_a", keyId: k.keyId, publicKey: k.x, label: "worker-1" });
		expect(fake.table("agentSigningKey")[0].revokedAt).toBeUndefined();
		expect((await register("key-a", k, { label: "worker-2" })).status).toBe(200);
		expect(fake.table("agentSigningKey")).toHaveLength(1);
		expect(fake.table("agentSigningKey")[0].label).toBe("worker-2");
	});

	it("never stores a key without a valid directory signature for its own signer host", async () => {
		const k = agentKey();
		expect((await register("key-a", k, { authority: `other.${DOMAIN}` })).status).toBe(400);
		const thief = agentKey();
		const forged = { publicKey: k.x, directorySignature: directorySignature({ ...thief, keyId: k.keyId }, `acme.${DOMAIN}`, nowS(), nowS() + 86_400) };
		expect((await any(SdkKeys).POST(keyed("/api/agent-signing/sdk/keys", "key-a", { method: "POST", body: JSON.stringify(forged) }))).status).toBe(400);
		expect(fake.table("agentSigningKey")).toHaveLength(0);
	});

	it("refuses windows that are too long, already short, or in the future", async () => {
		const k = agentKey();
		const t = nowS();
		for (const [created, expires] of [
			[t, t + 8 * 86_400],
			[t - 86_400, t + 600],
			[t + 3600, t + 7200],
			[t, t],
		]) {
			expect((await register("key-a", k, { created, expires })).status).toBe(400);
		}
	});

	it("refuses malformed bodies and private keys never come into it", async () => {
		const bad = ["{", JSON.stringify({ publicKey: "abc" }), JSON.stringify({ publicKey: agentKey().x, directorySignature: { created: "1", expires: 2, signature: "x" } }), JSON.stringify({ publicKey: agentKey().x, label: "<script>", directorySignature: { created: 1, expires: 2, signature: "x" } })];
		for (const body of bad) expect((await any(SdkKeys).POST(keyed("/api/agent-signing/sdk/keys", "key-a", { method: "POST", body }))).status).toBe(400);
		expect((await register(null, agentKey())).status).toBe(401);
	});

	it("keeps a revoked key revoked", async () => {
		const k = agentKey();
		await register("key-a", k);
		const id = fake.table("agentSigningKey")[0].id;
		expect((await revoke(id)).status).toBe(200);
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "agent_signing.key.revoke", metadata: expect.objectContaining({ keyId: k.keyId }) }));
		const again = await register("key-a", k);
		expect(again.status).toBe(409);
		expect((await again.json()).code).toBe("revoked");
	});

	it("is rate limited per key", async () => {
		limiter.allowed = false;
		expect((await register("key-a", agentKey())).status).toBe(429);
	});
});

describe("the public directory", () => {
	beforeEach(async () => {
		await putName("acme");
	});

	it("lists published keys with each agent's signature, and nothing else", async () => {
		const a = agentKey();
		const b = agentKey();
		const lapsed = agentKey();
		await register("key-a", a);
		await register("key-a", b);
		await register("key-a", lapsed);
		fake.table("agentSigningKey")[2].signatureExpires = new Date(Date.now() - 1000);
		const res = await directory("acme");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/http-message-signatures-directory+json");
		expect(res.headers.get("cache-control")).toBe("public, max-age=300");
		const body = await res.json();
		expect(body.keys.map((k: { x: string }) => k.x).sort()).toEqual([a.x, b.x].sort());
		for (const k of body.keys) expect(Object.keys(k).sort()).toEqual(["crv", "kid", "kty", "use", "x"]);
		const input = res.headers.get("signature-input") as string;
		const sig = res.headers.get("signature") as string;
		expect(input.split(", ")).toHaveLength(2);
		expect(input).toContain(`keyid="${a.keyId}"`);
		expect(input).toContain('tag="http-message-signatures-directory"');
		expect(sig).toMatch(/^k0=:[A-Za-z0-9+/=]+:, k1=:[A-Za-z0-9+/=]+:$/);
		expect(JSON.stringify(body) + input + sig).not.toContain("worker-1");
	});

	it("drops a revoked key at once", async () => {
		const k = agentKey();
		await register("key-a", k);
		await revoke(fake.table("agentSigningKey")[0].id);
		const res = await directory("acme");
		expect((await res.json()).keys).toEqual([]);
		expect(res.headers.get("signature")).toBeNull();
	});

	it("answers 404 for unknown and malformed names", async () => {
		expect((await directory("nobody")).status).toBe(404);
		expect((await directory("../x")).status).toBe(404);
	});
});

describe("console: keys", () => {
	it("lists the environment's own keys and revokes only those", async () => {
		await putName("acme");
		const k = agentKey();
		await register("key-a", k);
		const view = (await (await consoleGet()).json()).data;
		expect(view.keys).toHaveLength(1);
		expect(view.keys[0]).toMatchObject({ keyId: k.keyId, label: "worker-1", published: true, revokedAt: null });
		session.tenant = "cfg_b";
		expect((await revoke(view.keys[0].id)).status).toBe(404);
		as([READ]);
		session.tenant = "cfg_a";
		expect((await revoke(view.keys[0].id)).status).toBe(403);
		expect(fake.table("agentSigningKey")[0].revokedAt).toBeUndefined();
	});
});
