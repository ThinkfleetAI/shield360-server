/**
 * @jest-environment node
 *
 * SHIELD: trusted device keys — the app-facing device API.
 *
 * /api/devices (register, list, revoke a user's devices) and
 * /api/devices/<kid> take a verified API key only and act on its own
 * environment; a key is a valid P-256 public key or refused; userRef is never
 * an email; every change is audited with a keyed hash of the user id and no
 * key material; malformed bodies get 400.
 */
import { generateKeyPairSync } from "crypto";
import { createDeviceDb } from "../../../../../test-support/edge-devices";

const db = createDeviceDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return db;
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
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Devices from "@/app/api/devices/route";
import * as Device from "@/app/api/devices/[kid]/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { normalizeDevicePublicKey } from "@/lib/platform/edge/device-keys";
import { routeContext } from "@/lib/next/route-params";

const audit = recordAuditEvent as jest.Mock;

function newKey() {
	const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	return {
		spki: (publicKey.export({ format: "der", type: "spki" }) as Buffer).toString("base64"),
		jwk: publicKey.export({ format: "jwk" }) as { kty: string; crv: string; x: string; y: string },
	};
}

function req(path: string, key: string | null, init: { method?: string; body?: unknown; raw?: string } = {}) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (key) {
		headers.authorization = `Bearer ${key}`;
		headers["x-database-config-id"] = KEYS[key]?.databaseConfigId ?? "cfg_x";
	}
	const body = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
	return new Request(`http://localhost${path}`, { method: init.method ?? "GET", headers, body });
}

const register = (key: string | null, body: unknown) => Devices.POST(req("/api/devices", key, { method: "POST", body }));
const revokeOne = (key: string | null, kid: string) => Device.DELETE(req(`/api/devices/${kid}`, key, { method: "DELETE" }), routeContext({ params: { kid } }));

beforeEach(() => {
	db.edgeDevice.rows.length = 0;
	limiter.allowed = true;
	audit.mockClear();
});

describe("POST /api/devices", () => {
	it("refuses a request without a verified API key", async () => {
		expect((await register(null, { publicKey: newKey().spki, userRef: "u_1" })).status).toBe(401);
		const forged = req("/api/devices", "key-a", { method: "POST", body: { publicKey: newKey().spki, userRef: "u_1" } });
		forged.headers.set("x-database-config-id", "cfg_b");
		expect((await Devices.POST(forged)).status).toBe(401);
		expect(db.edgeDevice.rows).toHaveLength(0);
	});

	it("registers an SPKI key in the key's own environment and returns its kid", async () => {
		const k = newKey();
		const res = await register("key-a", { publicKey: k.spki, userRef: "user_8f2a91", label: "Ada's laptop", scope: { app: "shop", paths: ["/checkout"] }, expiresInDays: 30 });
		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.kid).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
		const row = db.edgeDevice.rows[0];
		expect(row.databaseConfigId).toBe("cfg_a");
		expect(row.publicKey).toBe(normalizeDevicePublicKey(k.spki));
		expect(row.publicKey).toHaveLength(87);
		expect(row).toMatchObject({ userRef: "user_8f2a91", label: "Ada's laptop", trust: "software", app: "shop", routes: [], paths: ["/checkout"] });
		expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
	});

	it("accepts a JWK and the raw point, and keeps the kid when the same device registers again", async () => {
		const k = newKey();
		const first = await (await register("key-a", { publicKey: k.jwk, userRef: "u_1" })).json();
		const point = normalizeDevicePublicKey(k.jwk);
		const again = await register("key-a", { publicKey: point, userRef: "u_2", label: "renamed" });
		expect(again.status).toBe(200);
		expect((await again.json()).kid).toBe(first.kid);
		expect(db.edgeDevice.rows).toHaveLength(1);
		expect(db.edgeDevice.rows[0]).toMatchObject({ userRef: "u_2", label: "renamed" });
	});

	it("answers 400 for each kind of bad input", async () => {
		const k = newKey();
		const cases: [unknown, string][] = [
			[{ publicKey: "not-a-key", userRef: "u_1" }, "public_key"],
			[{ publicKey: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), userRef: "u_1" }, "public_key"],
			[{ publicKey: { ...k.jwk, crv: "P-384" }, userRef: "u_1" }, "public_key"],
			[{ publicKey: { ...k.jwk, d: "AAAA" }, userRef: "u_1" }, "private_key"],
			[{ publicKey: k.spki, userRef: "ada@example.com" }, "user_ref"],
			[{ publicKey: k.spki }, "user_ref"],
			[{ publicKey: k.spki, userRef: "x".repeat(129) }, "user_ref"],
			[{ publicKey: k.spki, userRef: "u_1", label: "x".repeat(81) }, "label"],
			[{ publicKey: k.spki, userRef: "u_1", label: "bad\nlabel" }, "label"],
			[{ publicKey: k.spki, userRef: "u_1", trust: "attested" }, "trust"],
			[{ publicKey: k.spki, userRef: "u_1", scope: { paths: ["checkout"] } }, "scope"],
			[{ publicKey: k.spki, userRef: "u_1", scope: { routes: Array.from({ length: 101 }, (_, i) => `r${i}`) } }, "scope"],
			[{ publicKey: k.spki, userRef: "u_1", expiresInDays: 0 }, "expiry"],
			[{ publicKey: k.spki, userRef: "u_1", expiresInDays: 3651 }, "expiry"],
		];
		for (const [body, code] of cases) {
			const res = await register("key-a", body);
			expect([res.status, (await res.json()).code]).toEqual([400, code]);
		}
		expect((await Devices.POST(req("/api/devices", "key-a", { method: "POST", raw: "{not json" }))).status).toBe(400);
		expect((await Devices.POST(req("/api/devices", "key-a", { method: "POST", raw: "[]" }))).status).toBe(400);
		expect((await Devices.POST(req("/api/devices", "key-a", { method: "POST", raw: JSON.stringify({ publicKey: k.spki, userRef: "u_1", label: "x".repeat(9000) }) }))).status).toBe(400);
		expect(db.edgeDevice.rows).toHaveLength(0);
		expect(audit).not.toHaveBeenCalled();
	});

	it("refuses a revoked key and a user with too many devices (409)", async () => {
		const k = newKey();
		const { kid } = await (await register("key-a", { publicKey: k.spki, userRef: "u_1" })).json();
		await revokeOne("key-a", kid);
		const again = await register("key-a", { publicKey: k.spki, userRef: "u_1" });
		expect([again.status, (await again.json()).code]).toEqual([409, "revoked"]);
		for (let i = 0; i < 50; i++) db.edgeDevice.rows.push({ id: `cldevice${i}xxxxxxx`, databaseConfigId: "cfg_a", userRef: "u_full", publicKey: `p${i}`, revokedAt: null, expiresAt: null, createdAt: new Date() });
		const full = await register("key-a", { publicKey: newKey().spki, userRef: "u_full" });
		expect([full.status, (await full.json()).code]).toEqual([409, "too_many"]);
	});

	it("audits with a keyed hash of the user id and no key material", async () => {
		const k = newKey();
		const { kid } = await (await register("key-a", { publicKey: k.spki, userRef: "user_8f2a91", label: "Phone" })).json();
		expect(audit).toHaveBeenCalledTimes(1);
		const event = audit.mock.calls[0][0];
		expect(event).toMatchObject({ action: "edge.device.register", targetType: "edge_device", targetId: kid, metadata: { tenantId: "cfg_a", apiKeyId: "apikey_a", trust: "software", created: true } });
		expect(event.metadata.userRefHash).toMatch(/^[0-9a-f]{24}$/);
		const text = JSON.stringify(event);
		expect(text).not.toContain("user_8f2a91");
		expect(text).not.toContain(k.spki.slice(30, 60));
		expect(text).not.toContain(db.edgeDevice.rows[0].publicKey.slice(10, 40));
	});

	it("answers 429 when the key is over its rate limit", async () => {
		limiter.allowed = false;
		const res = await register("key-a", { publicKey: newKey().spki, userRef: "u_1" });
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("30");
	});
});

describe("GET and DELETE /api/devices, DELETE /api/devices/<kid>", () => {
	async function seed() {
		const a1 = (await (await register("key-a", { publicKey: newKey().spki, userRef: "u_1", label: "one" })).json()).kid;
		const a2 = (await (await register("key-a", { publicKey: newKey().spki, userRef: "u_1", label: "two" })).json()).kid;
		const b1 = (await (await register("key-b", { publicKey: newKey().spki, userRef: "u_1", label: "other env" })).json()).kid;
		audit.mockClear();
		return { a1, a2, b1 };
	}

	it("lists a user's live devices in the key's environment only, without public keys", async () => {
		const { a1, a2 } = await seed();
		const res = await Devices.GET(req("/api/devices?userRef=u_1", "key-a"));
		expect(res.status).toBe(200);
		const { devices } = await res.json();
		expect(devices.map((d: { kid: string }) => d.kid).sort()).toEqual([a1, a2].sort());
		expect(JSON.stringify(devices)).not.toMatch(/publicKey/);
		expect((await Devices.GET(req("/api/devices", "key-a"))).status).toBe(400);
		expect((await Devices.GET(req("/api/devices?userRef=a@b.co", "key-a"))).status).toBe(400);
		expect((await Devices.GET(req("/api/devices?userRef=u_1", null))).status).toBe(401);
	});

	it("revokes one device; another environment's device is not found", async () => {
		const { a1, b1 } = await seed();
		expect((await revokeOne("key-a", b1)).status).toBe(404);
		expect(db.edgeDevice.rows.find((r) => r.id === b1)?.revokedAt).toBeNull();
		const res = await revokeOne("key-a", a1);
		expect(res.status).toBe(200);
		expect(db.edgeDevice.rows.find((r) => r.id === a1)?.revokedAt).toBeInstanceOf(Date);
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "edge.device.revoke", targetId: a1 }));
		expect((await revokeOne("key-a", a1)).status).toBe(200);
		expect((await revokeOne("key-a", "bad id!")).status).toBe(400);
		expect((await revokeOne(null, a1)).status).toBe(401);
	});

	it("revokes all of a user's devices in the key's environment only", async () => {
		const { b1 } = await seed();
		const res = await Devices.DELETE(req("/api/devices?userRef=u_1", "key-a", { method: "DELETE" }));
		expect(await res.json()).toEqual({ revoked: 2 });
		expect(db.edgeDevice.rows.find((r) => r.id === b1)?.revokedAt).toBeNull();
		const event = audit.mock.calls[0][0];
		expect(event.action).toBe("edge.device.revoke_user");
		expect(event.metadata.count).toBe(2);
		expect(JSON.stringify(event)).not.toContain("u_1");
		expect((await Devices.DELETE(req("/api/devices", "key-a", { method: "DELETE" }))).status).toBe(400);
		expect((await Devices.DELETE(req("/api/devices?userRef=u_1&userRef=u_2", "key-a", { method: "DELETE" }))).status).toBe(400);
	});
});
