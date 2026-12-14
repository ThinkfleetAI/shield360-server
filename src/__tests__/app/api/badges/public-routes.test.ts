/**
 * @jest-environment node
 *
 * SHIELD: "Secured by Shield360" badge — the public endpoints. No session;
 * rate limited per address; short caching with an ETag; nothing about the
 * tenant beyond what the owner chose to show; a signed statement that
 * verifies offline with the published key and expires; revocation (switching
 * off, a failing check, a stale evaluation, a lapsed module) showing at once;
 * and the best-effort site check on the image.
 */
import { createPublicKey, generateKeyPairSync, verify } from "crypto";
import { createBadgeDb } from "../../../../../test-support/app-badges";

const fake = createBadgeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
const KEY = (() => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return { keyId: "kid_badge_routes", publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
})();
jest.mock("@/lib/platform/ai-code/attestation", () => ({ getAttestationKey: jest.fn(async () => KEY) }));
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
const mockModuleHeld = jest.fn();
jest.mock("@/lib/security/badges/plan", () => ({ holdsSecurityModule: (...a: unknown[]) => mockModuleHeld(...a), onPaidPlan: jest.fn() }));

import * as Statement from "@/app/api/badges/[id]/route";
import * as Keys from "@/app/api/badges/keys/route";
import * as Image from "@/app/badge/[file]/route";
import { BADGE_STATEMENT_TYPE } from "@/lib/security/badges/model";

const PUBLIC_ID = "AbCdEfGhIjKlMnOpQrStUvWx";
const get = (path: string, headers: Record<string, string> = {}) => new Request(`https://app.shield360.ai${path}`, { headers: { "x-forwarded-for": "203.0.113.9", ...headers } });
const statement = (id = PUBLIC_ID) => Statement.GET(get(`/api/badges/${id}`), { params: Promise.resolve({ id }) });
const image = (file = `${PUBLIC_ID}.svg`, headers: Record<string, string> = {}) => Image.GET(get(`/badge/${file}`, headers), { params: Promise.resolve({ file }) });

function seed(over: Record<string, unknown> = {}) {
	fake.badges.push({
		id: "cbadge00000000000000000001",
		publicId: PUBLIC_ID,
		databaseConfigId: "tenant-a",
		app: "checkout-api",
		displayName: "Acme Checkout",
		enabled: true,
		checks: ["reporting", "guard"],
		allowedDomains: ["acme.com"],
		showOrganisation: false,
		status: "verified",
		results: [
			{ id: "reporting", passed: true, lastSeen: "2026-10-29T11:59:00.000Z" },
			{ id: "guard", passed: true, lastSeen: "2026-10-28T09:00:00.000Z" },
		],
		evaluatedAt: new Date(Date.now() - 5 * 60_000),
		createdByUserId: "user-secret-id",
		...over,
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	fake.reset();
	fake.addConfig({ id: "tenant-a", projectId: "p1", organisationId: "org1", organisationName: "Acme Corp" });
	fake.addKey({ databaseConfigId: "tenant-a", keyId: KEY.keyId, publicKeyPem: KEY.publicKeyPem });
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
	mockModuleHeld.mockResolvedValue(true);
	process.env.NEXTAUTH_URL = "https://app.shield360.ai";
});

describe("GET /api/badges/<id>", () => {
	it("gives a statement that verifies offline with the published key, and expires within the hour", async () => {
		seed();
		const res = await statement();
		expect(res.status).toBe(200);
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
		expect(res.headers.get("Cache-Control")).toMatch(/^public, max-age=(\d|[1-9]\d|[12]\d\d|300)$/);
		const { data } = await res.json();
		expect(data).toMatchObject({ status: "verified", app: "Acme Checkout", organisation: null, checks: ["reporting", "guard"], domains: ["acme.com"], kid: KEY.keyId });

		const [h, c, s] = data.statement.split(".");
		const header = JSON.parse(Buffer.from(h, "base64url").toString());
		expect(header).toEqual({ alg: "EdDSA", typ: BADGE_STATEMENT_TYPE, kid: KEY.keyId });

		const keysRes = await Keys.GET(get(`/api/badges/keys?kid=${header.kid}`));
		expect(keysRes.status).toBe(200);
		const jwk = (await keysRes.json()).keys[0];
		expect(jwk).toMatchObject({ kty: "OKP", crv: "Ed25519", kid: KEY.keyId, alg: "EdDSA" });
		const publicKey = createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, format: "jwk" });
		expect(verify(null, Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, "base64url"))).toBe(true);

		const claims = JSON.parse(Buffer.from(c, "base64url").toString());
		expect(claims.sub).toBe(`badge:${PUBLIC_ID}`);
		expect(claims.exp - claims.iat).toBeLessThanOrEqual(3600);
		expect(claims.exp * 1000).toBeLessThanOrEqual(Date.parse(claims.verified_at) + 60 * 60_000);

		// A statement whose claims were changed no longer verifies.
		const forged = Buffer.from(JSON.stringify({ ...claims, app: "Someone Else" })).toString("base64url");
		expect(verify(null, Buffer.from(`${h}.${forged}`), publicKey, Buffer.from(s, "base64url"))).toBe(false);
	});

	it("reveals nothing of the tenant beyond what the owner chose", async () => {
		seed();
		const body = await (await statement()).json();
		// The signed statement is checked decoded: its signature is random
		// base64url, which can hold any short string ("p1") by chance.
		const [h, c] = String(body.data.statement).split(".");
		const decoded = { header: JSON.parse(Buffer.from(h, "base64url").toString()), claims: JSON.parse(Buffer.from(c, "base64url").toString()) };
		const text = JSON.stringify({ ...body, data: { ...body.data, statement: decoded } });
		for (const secret of ["tenant-a", "checkout-api", "Acme Corp", "org1", "p1", "user-secret-id", "cbadge00000000000000000001", "lastSeen", "2026-10-28T09:00"]) expect(text).not.toContain(secret);
	});

	it("names the organisation only when the owner opted in", async () => {
		seed({ showOrganisation: true });
		expect((await (await statement()).json()).data.organisation).toBe("Acme Corp");
	});

	it.each([
		["switched off", { enabled: false }],
		["failing", { status: "failing" }],
		["still pending", { status: "pending" }],
		["stale", { evaluatedAt: new Date(Date.now() - 61 * 60_000) }],
		["results disagreeing with the status", { results: [{ id: "reporting", passed: true }] }],
	])("answers a badge that is %s exactly as an unknown one", async (_label, over) => {
		const unknown = await (await statement("ZZZZZZZZZZZZZZZZZZZZZZZZ")).json();
		seed(over);
		const res = await statement();
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(unknown);
		expect(unknown).toEqual({ data: { status: "unavailable" } });
	});

	it("answers unavailable when the organisation no longer holds Security", async () => {
		seed();
		mockModuleHeld.mockResolvedValue(false);
		expect(await (await statement()).json()).toEqual({ data: { status: "unavailable" } });
	});

	it("never looks up a malformed id", async () => {
		const res = await statement("../../etc/passwd");
		expect(await res.json()).toEqual({ data: { status: "unavailable" } });
	});

	it("is rate limited per address", async () => {
		seed();
		mockConsume.mockResolvedValue({ allowed: false, resetMs: 12_000 });
		const res = await statement();
		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("12");
		expect(mockConsume).toHaveBeenCalledWith("badges:statement:203.0.113.9", expect.any(Number), 60_000);
	});
});

describe("GET /api/badges/keys", () => {
	it("needs a key id, and lists nothing", async () => {
		expect((await Keys.GET(get("/api/badges/keys"))).status).toBe(400);
		expect((await Keys.GET(get("/api/badges/keys?kid=../x"))).status).toBe(400);
		const unknown = await Keys.GET(get("/api/badges/keys?kid=nope"));
		expect(unknown.status).toBe(404);
		expect((await unknown.json()).keys).toEqual([]);
	});
});

describe("GET /badge/<id>.svg", () => {
	const text = async (res: Response) => res.text();

	it("shows the verified badge with short caching, an ETag and no active content", async () => {
		seed();
		const res = await image(undefined, { referer: "https://www.acme.com/pricing" });
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("image/svg+xml; charset=utf-8");
		expect(res.headers.get("Cache-Control")).toMatch(/^public, max-age=\d+$/);
		expect(Number(/max-age=(\d+)/.exec(res.headers.get("Cache-Control")!)![1])).toBeLessThanOrEqual(300);
		expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
		expect(res.headers.get("Vary")).toBe("Origin, Referer");
		const svg = await text(res);
		expect(svg).toContain("Secured by Shield360");
		expect(svg).toMatch(/verified \d{1,2} [A-Z][a-z]{2} \d{4}/);
		expect(svg).not.toMatch(/<script|href=|on[a-z]+=/i);

		const etag = res.headers.get("ETag")!;
		const again = await image(undefined, { referer: "https://www.acme.com/", "if-none-match": etag });
		expect(again.status).toBe(304);
	});

	it("shows verification unavailable on a site the owner did not register (best effort)", async () => {
		seed();
		expect(await text(await image(undefined, { referer: "https://copycat.example/" }))).toContain("verification unavailable");
		expect(await text(await image(undefined, { origin: "https://copycat.example" }))).toContain("verification unavailable");
		// A page that sends no Referer cannot be judged: shown.
		expect(await text(await image())).toContain("Secured by Shield360");
		// Shield360's own preview.
		expect(await text(await image(undefined, { referer: "https://app.shield360.ai/agents/x?tab=security" }))).toContain("Secured by Shield360");
	});

	it("is revoked at once when switched off, and is the same for an unknown or malformed id", async () => {
		seed();
		const before = await text(await image());
		expect(before).toContain("Secured by Shield360");
		fake.badges[0].enabled = false;
		const off = await image();
		const offSvg = await text(off);
		expect(offSvg).toContain("verification unavailable");
		expect(offSvg).not.toContain("Acme");
		expect(offSvg).toBe(await text(await image("ZZZZZZZZZZZZZZZZZZZZZZZZ.svg")));
		expect(offSvg).toBe(await text(await image("not-a-badge.png")));
	});

	it("is rate limited per address", async () => {
		mockConsume.mockResolvedValue({ allowed: false, resetMs: 1000 });
		expect((await image()).status).toBe(429);
	});
});
