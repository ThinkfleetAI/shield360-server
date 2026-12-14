/**
 * @jest-environment node
 *
 * SHIELD: trusted device keys — kiosk pairing.
 *
 * The kiosk asks with the app's public browser key and a signature proving it
 * holds its private key (never a secret key or an Authorization header), and
 * gets a 6-digit code stored only as an HMAC. The app's server confirms the
 * code with its API key; a code works once, expires in 10 minutes, wrong codes
 * end pending pairings after MAX_ATTEMPTS, and every route is rate limited.
 */
import { generateKeyPairSync, sign, type KeyObject } from "crypto";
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
const BROWSER_A = "s360_web_" + "a".repeat(32);
const BROWSER_B = "s360_web_" + "b".repeat(32);
jest.mock("@/lib/platform/browser-rum/store", () => ({
	findActiveKey: jest.fn(async (k: string) =>
		k === "s360_web_" + "a".repeat(32)
			? { id: "bk_a", databaseConfigId: "cfg_a", origins: ["https://kiosk.example.com"], queryParams: [] }
			: k === "s360_web_" + "b".repeat(32)
				? { id: "bk_b", databaseConfigId: "cfg_b", origins: [], queryParams: [] }
				: null
	),
}));
const limiter = { deny: new Set<string>() };
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({
		consume: jest.fn(async (name: string) => ({ allowed: ![...limiter.deny].some((p) => name.startsWith(p)), remaining: 0, resetMs: 10_000 })),
	}),
}));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Pairings from "@/app/api/devices/pairings/route";
import * as Poll from "@/app/api/devices/pairings/[pairingId]/route";
import * as Confirm from "@/app/api/devices/pairings/confirm/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { MAX_ATTEMPTS, MAX_PENDING } from "@/lib/platform/edge/device-pairing";
import { routeContext } from "@/lib/next/route-params";

const audit = recordAuditEvent as jest.Mock;

type Kiosk = { privateKey: KeyObject; spki: string };
function kiosk(): Kiosk {
	const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	return { privateKey, spki: (publicKey.export({ format: "der", type: "spki" }) as Buffer).toString("base64") };
}
const nowS = () => Math.floor(Date.now() / 1000);
function proof(k: Kiosk, ts = nowS(), der = false) {
	const sig = sign("sha256", Buffer.from(`${ts}\nPOST\n/api/devices/pairings`), { key: k.privateKey, dsaEncoding: der ? "der" : "ieee-p1363" });
	return { ts, sig: sig.toString("base64url") };
}

function pairReq(body: unknown, opts: { key?: string | null; origin?: string; authorization?: string; raw?: string } = {}) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (opts.origin) headers.origin = opts.origin;
	if (opts.authorization) headers.authorization = opts.authorization;
	const key = opts.key === undefined ? BROWSER_A : opts.key;
	const q = key ? `?key=${encodeURIComponent(key)}` : "";
	return new Request(`http://localhost/api/devices/pairings${q}`, { method: "POST", headers, body: opts.raw ?? JSON.stringify(body) });
}
const startPairing = (k: Kiosk, opts: Parameters<typeof pairReq>[1] = {}, extra: Record<string, unknown> = {}) => Pairings.POST(pairReq({ publicKey: k.spki, label: "Lobby kiosk", ...proof(k), ...extra }, opts));
const poll = (id: string, key = BROWSER_A) => Poll.GET(new Request(`http://localhost/api/devices/pairings/${id}?key=${key}`), routeContext({ params: { pairingId: id } }));
function confirm(body: unknown, key: string | null = "key-a") {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (key) {
		headers.authorization = `Bearer ${key}`;
		headers["x-database-config-id"] = KEYS[key].databaseConfigId;
	}
	return Confirm.POST(new Request("http://localhost/api/devices/pairings/confirm", { method: "POST", headers, body: JSON.stringify(body) }));
}
const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

beforeEach(() => {
	db.edgeDevice.rows.length = 0;
	db.edgeDevicePairing.rows.length = 0;
	limiter.deny.clear();
	audit.mockClear();
});

describe("POST /api/devices/pairings (the kiosk)", () => {
	it("starts a pairing with a 6-digit code kept only as an HMAC", async () => {
		const k = kiosk();
		const res = await startPairing(k);
		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.code).toMatch(/^[0-9]{6}$/);
		expect(body.pairingId).toMatch(/^[A-Za-z0-9_-]{22}$/);
		expect(new Date(body.expiresAt).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
		const row = db.edgeDevicePairing.rows[0];
		expect(row).toMatchObject({ databaseConfigId: "cfg_a", browserKeyId: "bk_a", label: "Lobby kiosk", status: "pending" });
		expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
		expect(JSON.stringify(row)).not.toContain(`"${body.code}"`);
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "edge.device.pairing.create" }));
		expect(JSON.stringify(audit.mock.calls)).not.toContain(body.code);
	});

	it("accepts a DER signature and an allowed browser origin, with CORS headers", async () => {
		const k = kiosk();
		const res = await Pairings.POST(pairReq({ publicKey: k.spki, ...proof(k, nowS(), true) }, { origin: "https://kiosk.example.com" }));
		expect(res.status).toBe(201);
		expect(res.headers.get("access-control-allow-origin")).toBe("https://kiosk.example.com");
	});

	it("refuses secret keys, Authorization headers, unknown keys and other origins", async () => {
		const k = kiosk();
		const secret = "shield360-" + "x".repeat(40);
		expect((await startPairing(k, { key: secret })).status).toBe(401);
		expect((await startPairing(k, { authorization: `Bearer ${secret}` })).status).toBe(401);
		expect((await startPairing(k, { authorization: "Bearer something" })).status).toBe(401);
		expect((await startPairing(k, { key: null })).status).toBe(401);
		expect((await startPairing(k, { key: "s360_web_" + "z".repeat(32) })).status).toBe(401);
		expect((await startPairing(k, { origin: "https://evil.example.net" })).status).toBe(403);
		expect(db.edgeDevicePairing.rows).toHaveLength(0);
	});

	it("answers 400 for a bad body, key or proof", async () => {
		const k = kiosk();
		const other = kiosk();
		expect((await Pairings.POST(pairReq(null, { raw: "{" }))).status).toBe(400);
		expect((await Pairings.POST(pairReq({ publicKey: "nope", ...proof(k) }))).status).toBe(400);
		expect((await Pairings.POST(pairReq({ publicKey: k.spki, label: "x".repeat(81), ...proof(k) }))).status).toBe(400);
		expect((await Pairings.POST(pairReq({ publicKey: k.spki }))).status).toBe(400);
		expect((await Pairings.POST(pairReq({ publicKey: k.spki, ...proof(other) }))).status).toBe(400);
		expect((await Pairings.POST(pairReq({ publicKey: k.spki, ...proof(k, nowS() - 600) }))).status).toBe(400);
		expect(db.edgeDevicePairing.rows).toHaveLength(0);
	});

	it("is rate limited per address and per browser key, and caps pending pairings", async () => {
		limiter.deny.add("devices:pair:addr:");
		expect((await startPairing(kiosk())).status).toBe(429);
		limiter.deny.clear();
		limiter.deny.add("devices:pair:key:");
		expect((await startPairing(kiosk())).status).toBe(429);
		limiter.deny.clear();
		for (let i = 0; i < MAX_PENDING; i++) expect((await startPairing(kiosk())).status).toBe(201);
		expect((await startPairing(kiosk())).status).toBe(409);
	});
});

describe("confirming and polling", () => {
	async function started() {
		const k = kiosk();
		const body = await (await startPairing(k)).json();
		return { k, ...body } as { k: Kiosk; pairingId: string; code: string };
	}

	it("registers the kiosk's key for the user once, and the kiosk learns its kid", async () => {
		const { pairingId, code } = await started();
		expect(await (await poll(pairingId)).json()).toMatchObject({ status: "pending" });
		const res = await confirm({ code, userRef: "user_8f2a91", label: "Front desk", scope: { paths: ["/display"] } });
		expect(res.status).toBe(201);
		const { kid } = await res.json();
		expect(db.edgeDevice.rows[0]).toMatchObject({ id: kid, databaseConfigId: "cfg_a", userRef: "user_8f2a91", label: "Front desk", trust: "software", paths: ["/display"] });
		expect(await (await poll(pairingId)).json()).toMatchObject({ status: "confirmed", kid });
		// Single use.
		expect((await confirm({ code, userRef: "user_other" })).status).toBe(400);
		expect(db.edgeDevice.rows).toHaveLength(1);
		const event = audit.mock.calls.find((c) => c[0].action === "edge.device.pairing.confirm")![0];
		expect(event.targetId).toBe(kid);
		expect(JSON.stringify(event)).not.toContain("user_8f2a91");
		expect(JSON.stringify(event)).not.toContain(code);
	});

	it("keeps environments apart: another environment's key cannot confirm or poll", async () => {
		const { pairingId, code } = await started();
		expect((await confirm({ code, userRef: "u_1" }, "key-b")).status).toBe(400);
		expect((await poll(pairingId, BROWSER_B)).status).toBe(404);
		expect((await confirm({ code, userRef: "u_1" }, "key-a")).status).toBe(201);
	});

	it("ends pending pairings after MAX_ATTEMPTS wrong codes", async () => {
		const { pairingId, code } = await started();
		for (let i = 0; i < MAX_ATTEMPTS; i++) expect((await confirm({ code: wrongCode(code), userRef: "u_1" })).status).toBe(400);
		expect(await (await poll(pairingId)).json()).toMatchObject({ status: "expired" });
		expect((await confirm({ code, userRef: "u_1" })).status).toBe(400);
		expect(db.edgeDevice.rows).toHaveLength(0);
	});

	it("refuses an expired code", async () => {
		const { pairingId, code } = await started();
		db.edgeDevicePairing.rows[0].expiresAt = new Date(Date.now() - 1000);
		expect((await confirm({ code, userRef: "u_1" })).status).toBe(400);
		expect(await (await poll(pairingId)).json()).toMatchObject({ status: "expired" });
	});

	it("checks the confirm body and the API key, and is rate limited per environment", async () => {
		const { code } = await started();
		expect((await confirm({ code, userRef: "u_1" }, null)).status).toBe(401);
		expect((await confirm({ code: "12345", userRef: "u_1" })).status).toBe(400);
		expect((await confirm({ code, userRef: "ada@example.com" })).status).toBe(400);
		expect((await confirm({ code, userRef: "u_1", expiresInDays: -1 })).status).toBe(400);
		expect((await confirm({ code, userRef: "u_1", scope: { paths: ["x"] } })).status).toBe(400);
		limiter.deny.add("devices:confirm:env:");
		expect((await confirm({ code, userRef: "u_1" })).status).toBe(429);
		limiter.deny.clear();
		limiter.deny.add("devices:confirm:apikey");
		expect((await confirm({ code, userRef: "u_1" })).status).toBe(429);
		limiter.deny.clear();
		// None of the refusals above used the code up.
		expect((await confirm({ code, userRef: "u_1" })).status).toBe(201);
	});

	it("answers the poll's bad ids, unknown ids and rate limit", async () => {
		expect((await poll("short")).status).toBe(400);
		expect((await poll("A".repeat(22))).status).toBe(404);
		limiter.deny.add("devices:poll:addr:");
		expect((await poll("A".repeat(22))).status).toBe(429);
	});
});
