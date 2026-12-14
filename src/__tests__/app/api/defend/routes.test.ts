/**
 * @jest-environment node
 *
 * SHIELD: Defend — the SDK routes and the console route. Every SDK route takes
 * the Bearer project API key only (never a session), reads the key's own
 * environment, refuses malformed JSON with 400 and bad fields with a 400
 * naming them. The policy is a JWS of type shield360-defend+jws the returned
 * key verifies; decide takes rates from the rule set, never the request; a
 * trap hit in a report becomes a shared block at once. The console route
 * needs the rules' manage permissions to change anything.
 */
import { createPublicKey, generateKeyPairSync } from "crypto";

const mockConsume = jest.fn(async () => ({ allowed: true, resetMs: 0 }));
const mockAllowsConfig = jest.fn(async () => true);
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: () => ({ allowsConfig: mockAllowsConfig }) }));
jest.mock("@/lib/billing/protected-apps", () => ({ noteProtectedApps: jest.fn() }));
jest.mock("@/lib/platform/ai-code/attestation", () => ({ ...jest.requireActual("@/lib/platform/ai-code/attestation"), getAttestationKey: jest.fn() }));
jest.mock("@/lib/security/defend/serve", () => ({ readDefendPolicyBody: jest.fn() }));
jest.mock("@/lib/security/defend/store", () => ({
	notePolicyFetch: jest.fn(async () => undefined),
	writeEvents: jest.fn(async (_db: string, r: { events: unknown[] }) => r.events.length),
	actOnTrapHits: jest.fn(async () => [{ ip: "203.0.113.5", outcome: "blocked" }]),
	getDefendSettings: jest.fn(async () => ({ trapAction: "block", trapTtlMinutes: 60, killSwitch: false, updatedAt: null })),
	saveDefendSettings: jest.fn(async () => ({ trapAction: "monitor", trapTtlMinutes: 60, killSwitch: false, updatedAt: null })),
	installedApps: jest.fn(async () => []),
	recentEvents: jest.fn(async () => ({ events: [], counts: {} })),
}));
jest.mock("@/lib/platform/response-rules/store", () => ({ ...jest.requireActual("@/lib/platform/response-rules/store"), environmentOf: jest.fn(async (id: string) => ({ databaseConfigId: id, projectId: "p1", organisationId: "o1" })) }));
jest.mock("@/lib/platform/response-rules/delivery", () => ({ edgeDecisionsVersion: jest.fn(async () => "lists-v7"), EDGE_DECISIONS_EVERY_SECONDS: 5 }));
jest.mock("@/lib/security/rules/serve", () => ({ ruleSetInForce: jest.fn() }));
jest.mock("@/lib/security/rules/http", () => ({ rulesCaller: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ allows: (perms: string[], key: string) => perms.includes(key), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/current", () => ({ withCurrentOrganisationPermission: (_k: string, h: unknown) => h }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h }));
jest.mock("@/lib/platform/edge/block-address", () => ({ ...jest.requireActual("@/lib/platform/edge/block-address"), canSeeClientIps: jest.fn(async () => false) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET as policyGET } from "@/app/api/defend/policy/route";
import { GET as decisionsGET } from "@/app/api/defend/decisions/route";
import { POST as decidePOST } from "@/app/api/defend/decide/route";
import { POST as reportPOST } from "@/app/api/defend/report/route";
import { GET as settingsGET, PUT as settingsPUT } from "@/app/api/defend/settings/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { parseJws, signatureValid } from "@/lib/platform/agent-authorization/signing";
import { readDefendPolicyBody } from "@/lib/security/defend/serve";
import { actOnTrapHits, notePolicyFetch, saveDefendSettings, writeEvents } from "@/lib/security/defend/store";
import { DEFEND_POLICY_TYPE, type DefendPolicyClaims } from "@/lib/security/defend/policy";
import { ruleSetInForce } from "@/lib/security/rules/serve";
import { rulesCaller } from "@/lib/security/rules/http";
import { emptyGroups, parseRule } from "@/lib/security/rules/model";

const TENANT = "cfg-acme";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const KEY = { keyId: "kid-1", publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
const BODY = { killSwitch: false, rules: [{ id: "a", action: "block", paths: ["/admin"] }], deny: ["198.51.100.1"], challenge: [], allow: [], listsVersion: "lists-v7", traps: { action: "block", ttlSeconds: 3600 } };
const post = (fn: (r: Request) => Promise<Response>, path: string, body: string) => fn(new Request(`http://x${path}`, { method: "POST", body, headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
	jest.clearAllMocks();
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: TENANT, userId: "u1" }]);
	(getAttestationKey as jest.Mock).mockResolvedValue(KEY);
	(readDefendPolicyBody as jest.Mock).mockResolvedValue(BODY);
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
});

describe("SDK routes refuse anything but the project API key", () => {
	it.each([
		["policy", () => policyGET(new Request("http://x/api/defend/policy?app=shop"))],
		["decisions", () => decisionsGET(new Request("http://x/api/defend/decisions?app=shop"))],
		["decide", () => post(decidePOST, "/api/defend/decide", "{}")],
		["report", () => post(reportPOST, "/api/defend/report", "{}")],
	])("%s", async (_name, call) => {
		(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "session", databaseConfigId: TENANT }]);
		expect((await call()).status).toBe(401);
		(resolveRequestAuth as jest.Mock).mockResolvedValue(["Unauthorized", null]);
		expect((await call()).status).toBe(401);
	});

	it("rate limits per environment", async () => {
		mockConsume.mockResolvedValueOnce({ allowed: false, resetMs: 2000 });
		const res = await policyGET(new Request("http://x/api/defend/policy?app=shop"));
		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("2");
		expect(mockConsume).toHaveBeenCalledWith(`defend:policy:${TENANT}`, expect.any(Number), 60_000);
	});
});

describe("GET /api/defend/policy", () => {
	it("needs a well-formed app name", async () => {
		expect((await policyGET(new Request("http://x/api/defend/policy"))).status).toBe(400);
		expect((await policyGET(new Request("http://x/api/defend/policy?app=%22x%22"))).status).toBe(400);
	});

	it("signs the key's own environment's policy for the app as a JWS the returned key verifies, and records the app as running Defend", async () => {
		const res = await policyGET(new Request("http://x/api/defend/policy?app=shop"));
		expect(res.status).toBe(200);
		expect(readDefendPolicyBody).toHaveBeenCalledWith(TENANT, "shop", true);
		expect(notePolicyFetch).toHaveBeenCalledWith(TENANT, "shop");
		const body = await res.json();
		const parsed = parseJws<DefendPolicyClaims>(body.config, DEFEND_POLICY_TYPE);
		if (!parsed.ok) throw new Error("not a Defend policy");
		expect(parsed.jws.claims).toMatchObject({ v: 1, app: "shop", deny: ["198.51.100.1"], listsVersion: "lists-v7" });
		const pem = createPublicKey({ key: body.keys[0], format: "jwk" }).export({ type: "spki", format: "pem" }).toString();
		expect(signatureValid(parsed.jws, pem)).toBe(true);
		const again = await policyGET(new Request("http://x/api/defend/policy?app=shop", { headers: { "If-None-Match": res.headers.get("ETag") as string } }));
		expect(again.status).toBe(304);
	});

	it("is a 503 without details when the policy cannot be built", async () => {
		(readDefendPolicyBody as jest.Mock).mockRejectedValue(new Error("db down with secret detail"));
		const res = await policyGET(new Request("http://x/api/defend/policy?app=shop"));
		expect(res.status).toBe(503);
		expect(JSON.stringify(await res.json())).not.toContain("secret");
	});
});

describe("GET /api/defend/decisions", () => {
	it("returns the lists' version with 304 when unchanged", async () => {
		const res = await decisionsGET(new Request("http://x/api/defend/decisions?app=shop"));
		expect(await res.json()).toEqual({ version: "lists-v7", everySeconds: 5 });
		const again = await decisionsGET(new Request("http://x/api/defend/decisions", { headers: { "If-None-Match": res.headers.get("ETag") as string } }));
		expect(again.status).toBe(304);
	});
});

describe("POST /api/defend/decide", () => {
	it("refuses malformed JSON and bad fields", async () => {
		expect((await post(decidePOST, "/api/defend/decide", "{not json")).status).toBe(400);
		expect((await post(decidePOST, "/api/defend/decide", JSON.stringify({ app: "shop", ip: "nope", ruleIds: ["a"] }))).status).toBe(400);
	});

	it("counts with the rule set's rates, ignoring ids that are not rate rules for the app", async () => {
		const r = parseRule({ id: "rl", name: "r", threat: { kind: "rate", requestsPerSecond: 2, burst: 3 }, action: { type: "block" } });
		if (!r.ok) throw new Error();
		(ruleSetInForce as jest.Mock).mockResolvedValue({ set: { rules: [r.rule], groups: emptyGroups() } });
		mockConsume.mockResolvedValueOnce({ allowed: true, resetMs: 0 }).mockResolvedValueOnce({ allowed: false, resetMs: 0 });
		const res = await post(decidePOST, "/api/defend/decide", JSON.stringify({ app: "shop", ip: "203.0.113.5", ruleIds: ["rl", "made-up"] }));
		// The first count is the route's own rate limit; the second is the client's, over its allowance.
		expect(await res.json()).toEqual({ over: { rl: true } });
		expect(mockConsume).toHaveBeenLastCalledWith(`defend:rate:${TENANT}:shop:rl:203.0.113.5`, 5, 1000);
	});
});

describe("POST /api/defend/report", () => {
	it("refuses malformed JSON, a bad event and an oversized body, writing nothing", async () => {
		expect((await post(reportPOST, "/api/defend/report", "{")).status).toBe(400);
		const bad = await post(reportPOST, "/api/defend/report", JSON.stringify({ app: "shop", events: [{ kind: "decision", ip: "x" }] }));
		expect(bad.status).toBe(400);
		expect((await bad.json()).err).toContain("events[0].ip");
		expect((await post(reportPOST, "/api/defend/report", "x".repeat(300 * 1024))).status).toBe(413);
		expect(writeEvents).not.toHaveBeenCalled();
	});

	it("stores events in the key's environment and turns trap hits into a shared block at once", async () => {
		const res = await post(reportPOST, "/api/defend/report", JSON.stringify({ app: "shop", sdk: "typescript", events: [{ kind: "trap_hit", ip: "203.0.113.5", path: "/.env", reasons: ["trap:decoy"] }] }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ accepted: 1, traps: ["blocked"] });
		expect(writeEvents).toHaveBeenCalledWith(TENANT, expect.objectContaining({ app: "shop" }));
		expect(actOnTrapHits).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: TENANT }), expect.any(Array), expect.objectContaining({ trapAction: "block" }));
	});
});

describe("/api/defend/settings", () => {
	const caller = { env: { databaseConfigId: TENANT, projectId: "p1", organisationId: "o1" }, userId: "u1", organisationId: "o1", callerAddress: null, canManage: true, canReadRasp: true };
	const put = (body: string) => settingsPUT(new Request("http://x/api/defend/settings", { method: "PUT", body }));

	it("reads the caller's current environment", async () => {
		(rulesCaller as jest.Mock).mockResolvedValue([null, caller]);
		const res = await settingsGET(new Request("http://x/api/defend/settings"));
		expect(res.status).toBe(200);
		expect(rulesCaller).toHaveBeenCalledWith(expect.any(Request), false);
	});

	it("refuses malformed JSON and invalid settings before anything else", async () => {
		expect((await put("{")).status).toBe(400);
		expect((await put(JSON.stringify({ trapAction: "explode" }))).status).toBe(400);
		expect(saveDefendSettings).not.toHaveBeenCalled();
	});

	it("needs the permission to stop agents to turn automatic containment on", async () => {
		(rulesCaller as jest.Mock).mockResolvedValue([null, { ...caller, principal: { permissions: ["collector.manage"] } }]);
		expect((await put(JSON.stringify({ containAgents: true }))).status).toBe(403);
		expect(saveDefendSettings).not.toHaveBeenCalled();
		(rulesCaller as jest.Mock).mockResolvedValue([null, { ...caller, principal: { permissions: ["agent_authorization.manage"] } }]);
		expect((await put(JSON.stringify({ containAgents: true }))).status).toBe(200);
		(rulesCaller as jest.Mock).mockResolvedValue([null, { ...caller, principal: { permissions: [] } }]);
		expect((await put(JSON.stringify({ containAgents: false }))).status).toBe(200);
	});

	it("needs the manage permissions to change settings", async () => {
		(rulesCaller as jest.Mock).mockResolvedValue([Response.json({ err: "no" }, { status: 403 }), null]);
		expect((await put(JSON.stringify({ trapTtlMinutes: 30 }))).status).toBe(403);
		expect(saveDefendSettings).not.toHaveBeenCalled();
		(rulesCaller as jest.Mock).mockResolvedValue([null, caller]);
		expect((await put(JSON.stringify({ trapTtlMinutes: 30 }))).status).toBe(200);
		expect(rulesCaller).toHaveBeenLastCalledWith(expect.any(Request), true);
		expect(saveDefendSettings).toHaveBeenCalledWith(TENANT, "u1", { trapTtlMinutes: 30 });
		// SHIELD: honeypot controls — the owner's rule: a trap hit always blocks; monitor is refused.
		expect((await put(JSON.stringify({ trapAction: "monitor" }))).status).toBe(400);
	});
});
