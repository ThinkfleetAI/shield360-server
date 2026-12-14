/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — POST /api/internal/patch-feed. Closed without a
 * publish secret, the secret compared in constant time, malformed JSON a
 * 400, nothing stored unless the Ed25519 signature verifies and every rule
 * passes; the feed is off without a public key.
 */
import { feedBody, feedDb, FEED_PACK, newKey, signDoc, type TestKey } from "../../../../../test-support/patch-feed";

const mockHolder: { db: ReturnType<typeof feedDb> | null } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { POST } from "@/app/api/internal/patch-feed/route";
import { POST as refreshPOST } from "@/app/api/security/patch-feed/refresh/route";
import { resetPatchFeedCache } from "@/lib/security/patch-feed/catalog";
import { getEdgeRulePacks } from "@/lib/security/patch-feed/effective";
import { PATCH_FEED_SECRET_HEADER } from "@/lib/security/patch-feed/publish-auth";

const SECRET = "p".repeat(40);
const ENV = ["SHIELD360_PATCH_FEED_PUBLISH_SECRET", "SHIELD360_PATCH_FEED_PUBLIC_KEY", "SHIELD360_PATCH_FEED_URL", "CRON_JOB_SECRET"] as const;
const saved: Record<string, string | undefined> = {};
let key: TestKey;

function post(body: string, headers: Record<string, string> = { [PATCH_FEED_SECRET_HEADER]: SECRET }) {
	return POST(new Request("http://localhost/api/internal/patch-feed", { method: "POST", headers: { "content-type": "application/json", ...headers }, body }));
}

const recent = (over: Record<string, unknown> = {}) => feedBody({ publishedAt: new Date(Date.now() - 60_000).toISOString(), ...over });

beforeAll(() => {
	key = newKey();
	for (const k of ENV) saved[k] = process.env[k];
});

afterAll(() => {
	for (const k of ENV) {
		if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
	}
});

beforeEach(() => {
	mockHolder.db = feedDb();
	process.env.SHIELD360_PATCH_FEED_PUBLISH_SECRET = SECRET;
	process.env.SHIELD360_PATCH_FEED_PUBLIC_KEY = key.publicPem;
	resetPatchFeedCache();
});

describe("POST /api/internal/patch-feed", () => {
	it("is closed (404) without a publish secret, or with one too short", async () => {
		delete process.env.SHIELD360_PATCH_FEED_PUBLISH_SECRET;
		expect((await post(JSON.stringify(signDoc(recent(), key)))).status).toBe(404);
		process.env.SHIELD360_PATCH_FEED_PUBLISH_SECRET = "short";
		expect((await post(JSON.stringify(signDoc(recent(), key)), { [PATCH_FEED_SECRET_HEADER]: "short" })).status).toBe(404);
		expect(mockHolder.db!.rows).toHaveLength(0);
	});

	it("refuses a missing or wrong secret (401)", async () => {
		expect((await post(JSON.stringify(signDoc(recent(), key)), {})).status).toBe(401);
		expect((await post(JSON.stringify(signDoc(recent(), key)), { [PATCH_FEED_SECRET_HEADER]: `${SECRET}x` })).status).toBe(401);
		expect(mockHolder.db!.rows).toHaveLength(0);
	});

	it("answers 400 to malformed JSON or a malformed document", async () => {
		expect((await post("{not json")).status).toBe(400);
		const res = await post(JSON.stringify({ format: "other", body: {}, signature: "x" }));
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual(expect.objectContaining({ field: "format", reason: "unknown_value" }));
	});

	it("refuses a signature that does not verify (403): another key, or a changed body", async () => {
		expect((await post(JSON.stringify(signDoc(recent(), newKey())))).status).toBe(403);
		const doc = signDoc(recent(), key);
		const tampered = { ...doc, body: { ...doc.body, edgePacks: [{ ...FEED_PACK, rules: [FEED_PACK.rules[0].replace("deny", "pass")] }] } };
		expect((await post(JSON.stringify(tampered))).status).toBe(403);
		expect(mockHolder.db!.rows).toHaveLength(0);
	});

	it("names the first invalid field of a signed feed (400) and stores nothing", async () => {
		const bad = recent({ edgePacks: [{ ...FEED_PACK, rules: [FEED_PACK.rules[0].replace("88000901", "941100")] }] });
		const res = await post(JSON.stringify(signDoc(bad, key)));
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual(expect.objectContaining({ field: "body.edgePacks[0].rules[0]", reason: "rule_id_out_of_range" }));
		expect(mockHolder.db!.rows).toHaveLength(0);
	});

	it("stores a valid signed feed and puts it in force; an older one is a 409", async () => {
		const res = await post(JSON.stringify(signDoc(recent(), key)));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ stored: true, version: "2026-11-21.1" });
		expect(getEdgeRulePacks().map((p) => p.id)).toContain(FEED_PACK.id);
		const again = await post(JSON.stringify(signDoc(recent(), key)));
		expect(await again.json()).toEqual({ stored: false, version: "2026-11-21.1" });
		const older = signDoc(feedBody({ version: "2026-11-01.1", publishedAt: "2026-11-01T00:00:00.000Z" }), key);
		expect((await post(JSON.stringify(older))).status).toBe(409);
		expect(mockHolder.db!.rows).toHaveLength(1);
	});

	it("is off (503) without a public key to verify with", async () => {
		delete process.env.SHIELD360_PATCH_FEED_PUBLIC_KEY;
		const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
		expect((await post(JSON.stringify(signDoc(recent(), key)))).status).toBe(503);
		expect(mockHolder.db!.rows).toHaveLength(0);
		warn.mockRestore();
	});

	it("answers 413 to a document over the size limit", async () => {
		const res = await post(JSON.stringify({ pad: "x".repeat(2 * 1024 * 1024 + 1) }));
		expect(res.status).toBe(413);
	});
});

describe("POST /api/security/patch-feed/refresh", () => {
	const cron = (headers: Record<string, string>) => refreshPOST(new Request("http://localhost/api/security/patch-feed/refresh", { method: "POST", headers }));

	it("is cron-only, and does nothing without SHIELD360_PATCH_FEED_URL", async () => {
		process.env.CRON_JOB_SECRET = "c".repeat(40);
		delete process.env.SHIELD360_PATCH_FEED_URL;
		expect((await cron({})).status).toBe(401);
		expect((await cron({ "x-cron-job": "wrong" })).status).toBe(401);
		const res = await cron({ "x-cron-job": "c".repeat(40) });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ran: false, reason: "no_url" });
	});
});
