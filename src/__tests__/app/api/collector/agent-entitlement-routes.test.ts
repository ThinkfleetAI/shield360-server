/**
 * @jest-environment node
 *
 * SHIELD: open-core agents — GET /api/collector/device/entitlement and
 * GET /api/collector/device/packs. Only an enrolled device's own collector
 * token; the organisation, project and environment come from that device,
 * never from the request; modules decide what is signed and served; a
 * self-hosted platform offers neither; no key, unknown modules and bad input
 * are refused; what is signed verifies with the key the agents pin.
 */

const mockAuth = jest.fn();
const mockEnvironment = jest.fn();
const mockEntitlements = jest.fn();

jest.mock("@/lib/platform/collector/enrollment", () => ({
	authenticateCollector: (...a: unknown[]) => mockAuth(...a),
	COLLECTOR_TOKEN_HEADER: "x-shield360-collector-token",
}));
jest.mock("@/lib/platform/collector/enforcement-store", () => ({
	environmentOf: (...a: unknown[]) => mockEnvironment(...a),
}));
jest.mock("@/lib/modules/entitlements", () => ({
	entitlementsFor: (...a: unknown[]) => mockEntitlements(...a),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
// The agents' pinned key for these tests: a fresh pair, never a real key.
jest.mock("@/lib/licensing/keys", () => {
	const { generateKeyPairSync } = jest.requireActual("crypto") as typeof import("crypto");
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		LICENSE_PUBLIC_KEYS: Object.freeze({ "test-kid": publicKey.export({ type: "spki", format: "der" }).toString("base64") }),
		REVOKED_LICENSE_IDS: new Set<string>(),
		__TEST_PEM: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	};
});

import { GET as getEntitlement } from "@/app/api/collector/device/entitlement/route";
import { GET as getPacks } from "@/app/api/collector/device/packs/route";
import { verifyAgentEntitlement } from "@/lib/licensing/agent-entitlement";
import { verifyLicense } from "@/lib/licensing/verify";
import { verifyPack, AGENT_PACKS } from "@/lib/licensing/packs";
import * as keysModule from "@/lib/licensing/keys";

const PEM = (keysModule as unknown as { __TEST_PEM: string }).__TEST_PEM;
const TOKEN = "s360c_device";
const HEADERS = { "x-shield360-collector-token": TOKEN };
const device = { id: "dev_1", databaseConfigId: "db_1", hostname: "laptop", kind: "machine", username: "" };

const entitlementReq = (headers: Record<string, string> = HEADERS, query = "") =>
	getEntitlement(new Request(`http://localhost/api/collector/device/entitlement${query}`, { headers }));
const packsReq = (names: string | null, headers: Record<string, string> = HEADERS) =>
	getPacks(
		new Request(`http://localhost/api/collector/device/packs${names === null ? "" : `?names=${encodeURIComponent(names)}`}`, { headers })
	);

const savedEnv = { ...process.env };
let errorSpy: jest.SpyInstance;

beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...savedEnv, SHIELD360_LICENSE_SIGNING_KEY: PEM, SHIELD360_LICENSE_SIGNING_KID: "test-kid" };
	delete process.env.SHIELD360_DEPLOYMENT;
	mockAuth.mockImplementation(async (token: string) => (token === TOKEN ? device : null));
	mockEnvironment.mockResolvedValue({ id: "db_1", name: "Prod", environment: "production", project: { id: "proj_1", name: "App", organisationId: "org_1" } });
	mockEntitlements.mockResolvedValue({ organisationId: "org_1", enforced: true, known: true, modules: ["security"], grants: [], discover: [], channel: "hosted" });
	errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	errorSpy.mockRestore();
});

afterAll(() => {
	process.env = savedEnv;
});

describe("GET /api/collector/device/entitlement", () => {
	it("refuses a missing or unknown collector token", async () => {
		expect((await entitlementReq({})).status).toBe(401);
		expect((await entitlementReq({ "x-shield360-collector-token": "s360c_other" })).status).toBe(401);
		expect(mockEnvironment).not.toHaveBeenCalled();
	});

	it("signs a 14-day entitlement scoped to the device's own organisation, project, environment and device", async () => {
		// A device cannot name another organisation or environment.
		const res = await entitlementReq(HEADERS, "?organisationId=org_evil&databaseConfigId=db_evil");
		expect(res.status).toBe(200);
		expect(res.headers.get("cache-control")).toBe("no-store");
		const body = await res.json();
		expect(mockEnvironment).toHaveBeenCalledWith("db_1");
		expect(mockEntitlements).toHaveBeenCalledWith("org_1");
		const verified = verifyAgentEntitlement(body.entitlement, { device: "dev_1" });
		expect(verified.ok).toBe(true);
		if (!verified.ok) return;
		const p = verified.payload;
		expect(p).toMatchObject({ v: 3, kind: "agent", kid: "test-kid", customer: { id: "org_1" }, project: "proj_1", environment: "db_1", device: "dev_1", deviceKind: "machine", modules: ["security"], graceDays: 7 });
		expect(p.licenseId).toMatch(/^ent_[0-9a-f]{16}$/);
		expect(Date.parse(p.expiresAt) - Date.parse(p.issuedAt)).toBe(14 * 24 * 60 * 60 * 1000);
		expect(p.features).toContain("agent.sequence");
		expect(p.features).not.toContain("collector.span_alerts");
		expect(body).toMatchObject({ expiresAt: p.expiresAt, modules: ["security"], features: p.features });
		// It can never be used as a deployment's licence.
		expect(verifyLicense(body.entitlement)).toMatchObject({ ok: false, reason: "unsupported_version" });
		// Bound to the device: another device's check refuses it.
		expect(verifyAgentEntitlement(body.entitlement, { device: "dev_2" })).toMatchObject({ ok: false, reason: "device_mismatch" });
	});

	it("signs what the organisation holds, nothing when it holds nothing, and everything where modules are not sold", async () => {
		mockEntitlements.mockResolvedValueOnce({ organisationId: "org_1", enforced: true, known: true, modules: [], grants: [], discover: [], channel: "hosted" });
		const none = await (await entitlementReq()).json();
		expect(none.modules).toEqual([]);
		expect(none.features).toEqual([]);
		mockEntitlements.mockResolvedValueOnce({ organisationId: "org_1", enforced: false, known: true, modules: [], grants: [], discover: [], channel: null });
		const all = await (await entitlementReq()).json();
		expect(all.modules).toEqual(["developer", "observability", "finance", "compliance", "security"]);
	});

	it("does not sign from modules it could not read", async () => {
		mockEntitlements.mockResolvedValueOnce({ organisationId: "org_1", enforced: true, known: false, modules: [], grants: [], discover: [], channel: "hosted" });
		const res = await entitlementReq();
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({ code: "modules_unknown" });
	});

	it("is not offered by a self-hosted platform, and needs an organisation", async () => {
		process.env.SHIELD360_DEPLOYMENT = "self-hosted";
		const selfHosted = await entitlementReq();
		expect(selfHosted.status).toBe(404);
		expect(await selfHosted.json()).toMatchObject({ code: "not_offered" });
		delete process.env.SHIELD360_DEPLOYMENT;
		mockEnvironment.mockResolvedValueOnce({ id: "db_1", project: null });
		const orphan = await entitlementReq();
		expect(orphan.status).toBe(404);
		expect(await orphan.json()).toMatchObject({ code: "no_organization" });
	});

	it("refuses without a signing key fit to sign, and never logs or returns the key", async () => {
		delete process.env.SHIELD360_LICENSE_SIGNING_KEY;
		const missing = await entitlementReq();
		expect(missing.status).toBe(503);
		expect(await missing.json()).toMatchObject({ code: "signing_unavailable" });
		// A key whose public half is not the pinned one.
		const { generateKeyPairSync } = jest.requireActual("crypto") as typeof import("crypto");
		const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
		process.env.SHIELD360_LICENSE_SIGNING_KEY = other;
		const res = await entitlementReq();
		expect(res.status).toBe(503);
		const text = await res.text();
		expect(text).not.toContain("PRIVATE KEY");
		for (const call of errorSpy.mock.calls) expect(JSON.stringify(call)).not.toMatch(/PRIVATE KEY|s360c_/);
	});
});

describe("GET /api/collector/device/packs", () => {
	it("refuses a missing or unknown token before reading the request", async () => {
		expect((await packsReq("sequence", {})).status).toBe(401);
		expect((await packsReq("sequence", { "x-shield360-collector-token": "s360c_other" })).status).toBe(401);
	});

	it("answers 400 to missing or malformed names", async () => {
		for (const names of [null, "", "Sequence", "sequence@", "a@b@c", "../etc", Array.from({ length: 17 }, (_, i) => `p${i}`).join(","), `sequence@${"x".repeat(40)}`]) {
			expect({ names, status: (await packsReq(names)).status }).toEqual({ names, status: 400 });
		}
		expect(mockEnvironment).not.toHaveBeenCalled();
	});

	it("serves entitled packs signed for the device's organisation, and lists the rest", async () => {
		const old = await (await packsReq("sequence@1999.01.01")).json();
		expect(old).toEqual({ packs: [], denied: [], unknown: ["sequence@1999.01.01"] });
		const res = await packsReq("sequence,injection@2026.11.18,nope");
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.unknown).toEqual(["nope"]);
		expect(body.denied).toEqual([]);
		expect(body.packs.map((p: { name: string }) => p.name)).toEqual(["sequence", "injection"]);
		for (const p of body.packs) {
			const v = verifyPack(p.jws);
			expect(v.ok).toBe(true);
			if (!v.ok) continue;
			expect(v.kid).toBe("test-kid");
			expect(v.claims).toMatchObject({ v: 1, pack: p.name, version: p.version, sequence: p.sequence, org: "org_1" });
			expect(v.claims.exp - v.claims.iat).toBe(14 * 24 * 60 * 60);
			expect(v.claims.content).toEqual(AGENT_PACKS[p.name].versions[0].content());
		}
	});

	it("denies packs whose module the organisation does not hold", async () => {
		mockEntitlements.mockResolvedValueOnce({ organisationId: "org_1", enforced: true, known: true, modules: ["finance"], grants: [], discover: [], channel: "hosted" });
		const body = await (await packsReq("sequence,injection")).json();
		expect(body).toEqual({ packs: [], denied: ["sequence", "injection"], unknown: [] });
	});

	it("answers 304 while the same packs are held", async () => {
		const first = await packsReq("sequence");
		const etag = first.headers.get("etag");
		expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
		const again = await packsReq("sequence", { ...HEADERS, "if-none-match": etag as string });
		expect(again.status).toBe(304);
		const other = await packsReq("injection", { ...HEADERS, "if-none-match": etag as string });
		expect(other.status).toBe(200);
	});

	it("is not offered by a self-hosted platform", async () => {
		process.env.SHIELD360_DEPLOYMENT = "self-hosted";
		expect((await packsReq("sequence")).status).toBe(404);
	});
});
