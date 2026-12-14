/**
 * @jest-environment node
 *
 * SHIELD: runtime protection (RASP) — GET /api/rasp/config: API key only,
 * the key's own environment, one app's settings and the platform's virtual
 * patches as a compact JWS (typ shield360-rasp+jws) under the environment's
 * attestation key, verifiable with the JWK it returns; 304 for an unchanged
 * config; the contract's unmanaged defaults (never the kill switch) without
 * the Security module.
 */
import { generateKeyPairSync } from "crypto";

const mockAllowsConfig = jest.fn();
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: jest.fn(async () => ({ allowed: true, resetMs: 0 })) }) }));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: () => ({ allowsConfig: mockAllowsConfig }) }));
jest.mock("@/lib/platform/ai-code/attestation", () => ({
	...jest.requireActual("@/lib/platform/ai-code/attestation"),
	getAttestationKey: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { raspSetting: { findUnique: jest.fn() }, raspEnvironmentDefaults: { findUnique: jest.fn(async () => null) }, raspCustomRule: { findMany: jest.fn() }, edgeSettings: { findUnique: jest.fn() }, securityRuleSetVersion: { findFirst: jest.fn(async () => null) }, virtualPatchDraft: { findMany: jest.fn(async () => []) }, virtualPatchProtection: { findMany: jest.fn(async () => []) } } }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET } from "@/app/api/rasp/config/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import prisma from "@/lib/prisma";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { parseJws, signatureValid } from "@/lib/platform/agent-authorization/signing";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { DEFAULT_RULES, RASP_CONFIG_TYPE, type RaspConfigClaims } from "@/lib/security/rasp/config";
import { createPublicKey } from "crypto";

const TENANT = "cfg-acme";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const KEY = {
	keyId: "kid-test-1",
	publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
	privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
const row = (over: Record<string, unknown> = {}) => ({
	app: "orders-api",
	enabled: true,
	killSwitch: false,
	snippets: false,
	mode: "monitor",
	attacks: { sql_injection: "block", xss: "block" },
	allowCommands: ["git"],
	allowHosts: ["api.example.com", "*.example.org"],
	allowFileRoots: ["/srv/app/data"],
	updatedAt: new Date("2026-10-29T00:00:00Z"),
	...over,
});

const get = (query = "?app=orders-api", headers: Record<string, string> = {}) => GET(new Request(`http://x/api/rasp/config${query}`, { headers }));

async function claimsOf(res: Response): Promise<{ claims: RaspConfigClaims; body: any }> {
	const body = await res.json();
	const parsed = parseJws<RaspConfigClaims>(body.config, RASP_CONFIG_TYPE);
	if (!parsed.ok) throw new Error("not a RASP config");
	return { claims: parsed.jws.claims, body };
}

beforeEach(() => {
	jest.clearAllMocks();
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: TENANT, userId: "u1" }]);
	(getAttestationKey as jest.Mock).mockResolvedValue(KEY);
	(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(row());
	(prisma.raspCustomRule.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.edgeSettings.findUnique as jest.Mock).mockResolvedValue(null);
	(contentPolicyFor as jest.Mock).mockResolvedValue({ settings: { storeContent: false } });
	mockAllowsConfig.mockResolvedValue(true);
});

describe("GET /api/rasp/config", () => {
	it("refuses a session or no credential", async () => {
		(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "session", databaseConfigId: TENANT }]);
		expect((await get()).status).toBe(401);
		(resolveRequestAuth as jest.Mock).mockResolvedValue(["Unauthorized", null]);
		expect((await get()).status).toBe(401);
	});

	it("needs a well-formed app name", async () => {
		expect((await get("")).status).toBe(400);
		expect((await get("?app=%22bad%22")).status).toBe(400);
	});

	it("signs in the environment's decoy paths, read from the key's own environment", async () => {
		(prisma.edgeSettings.findUnique as jest.Mock).mockResolvedValue({ waf: { deception: { action: "block", ttlMinutes: 5, paths: ["/.env", "/encoded%20path"] } } });
		const { claims } = await claimsOf(await get());
		expect(prisma.edgeSettings.findUnique).toHaveBeenCalledWith({ where: { databaseConfigId: TENANT }, select: { waf: true } });
		// Edge's own action and time are not the app's, and a path the SDK cannot match is left out.
		expect((claims as any).deception).toEqual({ paths: ["/.env"], action: "monitor", ttlSeconds: 900 });
	});

	it("reads no decoy paths without the module: the config is managed by nobody", async () => {
		mockAllowsConfig.mockResolvedValue(false);
		(prisma.edgeSettings.findUnique as jest.Mock).mockResolvedValue({ waf: { deception: { paths: ["/.env"] } } });
		const { claims } = await claimsOf(await get());
		expect(prisma.edgeSettings.findUnique).not.toHaveBeenCalled();
		expect(claims).not.toHaveProperty("deception");
	});

	it("reads the key's own environment, for the app asked", async () => {
		await get();
		expect(prisma.raspSetting.findUnique).toHaveBeenCalledWith({ where: { databaseConfigId_app: { databaseConfigId: TENANT, app: "orders-api" } } });
		expect(getAttestationKey).toHaveBeenCalledWith(TENANT);
	});

	it("signs the app's settings and the virtual patches as an EdDSA JWS the returned key verifies", async () => {
		const res = await get();
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toBe("private, max-age=30");
		const { claims, body } = await claimsOf(res);
		const header = JSON.parse(Buffer.from(body.config.split(".")[0], "base64url").toString());
		expect(header).toEqual({ alg: "EdDSA", typ: "shield360-rasp+jws", kid: KEY.keyId });
		expect(body.keys).toEqual([expect.objectContaining({ kty: "OKP", crv: "Ed25519", kid: KEY.keyId })]);
		const parsed = parseJws(body.config, RASP_CONFIG_TYPE);
		const jwkPem = createPublicKey({ key: body.keys[0], format: "jwk" }).export({ type: "spki", format: "pem" }).toString();
		expect(parsed.ok && signatureValid(parsed.jws, jwkPem)).toBe(true);
		expect(claims).toMatchObject({
			v: 1,
			app: "orders-api",
			killSwitch: false,
			snippets: false,
			mode: "monitor",
			// XSS never blocks, whatever is stored.
			attacks: { sql_injection: "block", xss: "monitor" },
			allow: { commands: ["git"], outboundHosts: ["api.example.com", "*.example.org"], fileRoots: ["/srv/app/data"] },
		});
		expect(claims.rules).toEqual(DEFAULT_RULES.rules);
		expect(claims.exp - claims.iat).toBe(7 * 24 * 60 * 60);
		expect(claims.version).toMatch(/^[a-f0-9]{64}$/);
	});

	// SHIELD: custom rules — signed inside the config, only those that apply to the app.
	it("signs the environment's enabled custom rules that apply to the app, in order", async () => {
		const ruleRow = (ruleId: string, over: Record<string, unknown> = {}) => ({ ruleId, name: ruleId, expression: 'request.path.startsWith("/admin")', action: "block", enabled: true, apps: [], updatedAt: new Date(), ...over });
		(prisma.raspCustomRule.findMany as jest.Mock).mockResolvedValue([
			ruleRow("all-apps"),
			ruleRow("this-app", { apps: ["orders-api"], action: "alert" }),
			ruleRow("other-app", { apps: ["billing"] }),
			ruleRow("off", { enabled: false }),
			ruleRow("broken", { expression: "request.path.matches(\"(a+)+\")" }),
		]);
		const { claims } = await claimsOf(await get());
		expect(prisma.raspCustomRule.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: TENANT } }));
		expect(claims.customRules).toEqual([
			{ id: "all-apps", name: "all-apps", expression: 'request.path.startsWith("/admin")', action: "block", enabled: true },
			{ id: "this-app", name: "this-app", expression: 'request.path.startsWith("/admin")', action: "alert", enabled: true },
		]);
	});

	it("sends no custom rules without the Security module", async () => {
		mockAllowsConfig.mockResolvedValue(false);
		(prisma.raspCustomRule.findMany as jest.Mock).mockResolvedValue([{ ruleId: "r", name: "r", expression: "true", action: "block", enabled: true, apps: [], updatedAt: new Date() }]);
		const { claims } = await claimsOf(await get());
		expect(claims.customRules).toBeNull();
		expect(prisma.raspCustomRule.findMany).not.toHaveBeenCalled();
	});

	it("answers 304 to the ETag it handed out, and a new config when the settings change", async () => {
		const first = await get();
		const etag = first.headers.get("ETag") as string;
		expect(etag).toMatch(/^".+"$/);
		const again = await get("?app=orders-api", { "If-None-Match": etag });
		expect(again.status).toBe(304);
		expect(again.headers.get("ETag")).toBe(etag);

		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(row({ killSwitch: true }));
		const changed = await get("?app=orders-api", { "If-None-Match": etag });
		expect(changed.status).toBe(200);
		expect(changed.headers.get("ETag")).not.toBe(etag);
		expect((await claimsOf(changed)).claims.killSwitch).toBe(true);
	});

	it("turns an app that is switched off into the kill switch", async () => {
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(row({ enabled: false }));
		expect((await claimsOf(await get())).claims.killSwitch).toBe(true);
	});

	it("gives an app with no settings the contract's defaults", async () => {
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(null);
		const { claims } = await claimsOf(await get());
		expect(claims).toMatchObject({ killSwitch: false, snippets: false, mode: "monitor", attacks: {}, allow: { commands: [], outboundHosts: [], fileRoots: [] } });
		expect(claims.rules).toEqual(DEFAULT_RULES.rules);
	});

	// SHIELD: RASP environment defaults — what the SDK is sent once they apply.
	it("signs the environment defaults for an app with no settings, and an app's own over them only when it left them", async () => {
		(prisma.raspEnvironmentDefaults.findUnique as jest.Mock).mockResolvedValue({ mode: "block", attacks: { ssrf: "off" }, iast: true, updatedAt: new Date() });
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(null);
		expect((await claimsOf(await get())).claims).toMatchObject({ mode: "block", attacks: { ssrf: "off" }, iast: "on" });
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(row({ followDefaults: false, mode: "monitor", attacks: {} }));
		const own = (await claimsOf(await get())).claims;
		expect(own).toMatchObject({ mode: "monitor", attacks: {} });
		expect(own.iast).toBeUndefined();
		(prisma.raspEnvironmentDefaults.findUnique as jest.Mock).mockResolvedValue(null);
	});

	it("allows snippets only where the app asks and the organisation stores content", async () => {
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(row({ snippets: true }));
		expect((await claimsOf(await get())).claims.snippets).toBe(false);
		(contentPolicyFor as jest.Mock).mockResolvedValue({ settings: { storeContent: true } });
		expect((await claimsOf(await get())).claims.snippets).toBe(true);
	});

	it("without the Security module, is never refused and hands out the unmanaged defaults", async () => {
		mockAllowsConfig.mockResolvedValue(false);
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(row({ killSwitch: true, snippets: true, mode: "block" }));
		const res = await get();
		expect(res.status).toBe(200);
		const { claims } = await claimsOf(res);
		expect(claims).toMatchObject({ killSwitch: false, snippets: false, mode: "monitor", attacks: {}, rules: null });
		expect(prisma.raspSetting.findUnique).not.toHaveBeenCalled();
	});

	it("answers 503, without detail, when the key cannot be read", async () => {
		(getAttestationKey as jest.Mock).mockRejectedValue(new Error("db down"));
		const res = await get();
		expect(res.status).toBe(503);
		expect(JSON.stringify(await res.json())).not.toContain("db down");
	});
});
