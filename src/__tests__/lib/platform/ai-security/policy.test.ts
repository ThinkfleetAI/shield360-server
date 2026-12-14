/**
 * @jest-environment node
 *
 * SHIELD: AI app security — the per-app policy parser (strict, field-named
 * refusals, monitor by default), the limit counters (windows, bounds, fail
 * open), and what SDK events may be stored (only AI security events, user ids
 * only as keyed hashes).
 */
import { generateKeyPairSync, verify, createPublicKey } from "crypto";
import { changedChecks, defaultAiSecurityPolicy, enforcing, isAppName, parseAiSecurityPolicy, storedAiSecurityPolicy } from "@/lib/platform/ai-security/policy";
import { MemoryCounterStore, parseSyncEntries, syncCounters, type CounterStore } from "@/lib/platform/ai-security/counters";
import { prepareAiSecurityEvents } from "@/lib/platform/ai-security/events";
import { signJws } from "@/lib/platform/agent-authorization/signing";
import { CONFIG_JWS_TYPE } from "@/lib/platform/ai-security/config";

jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn() }));
jest.mock("@/lib/alerts/place", () => ({ alertPlaceOfTenant: jest.fn(), dedupePart: (v: string) => v }));
jest.mock("@/lib/platform/collector/queries", () => ({ readCollector: jest.fn() }));
jest.mock("@/lib/platform/collector/enforcement-store", () => ({ effectiveEnforcementPolicy: jest.fn() }));
jest.mock("@/lib/platform/ai-code/attestation", () => ({ getAttestationKey: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

describe("policy", () => {
	it("monitors every check by default", () => {
		const p = defaultAiSecurityPolicy();
		expect(enforcing(p)).toEqual([]);
		expect(p.output.allowedDomains).toEqual([]);
	});

	it("applies a partial change over the current policy", () => {
		const r = parseAiSecurityPolicy({ output: { mode: "enforce", allowedDomains: ["Docs.Example.com", "*.cdn.example.com"] }, limits: { perUser: { requestsPerMinute: 30 } } });
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.policy.output.mode).toBe("enforce");
		expect(r.policy.output.allowedDomains).toEqual(["docs.example.com", "*.cdn.example.com"]);
		expect(r.policy.limits.perUser.requestsPerMinute).toBe(30);
		expect(r.policy.jailbreak.mode).toBe("monitor");
		expect(changedChecks(defaultAiSecurityPolicy(), r.policy)).toEqual(["output", "limits"]);
	});

	it.each([
		[{ output: { mode: "on" } }, "output.mode"],
		[{ output: { allowedDomains: ["not a domain"] } }, "output.allowedDomains"],
		[{ output: { canary: "short" } }, "output.canary"],
		[{ limits: { perUser: { tokensPerDay: -1 } } }, "limits.perUser.tokensPerDay"],
		[{ limits: { syncSeconds: 1 } }, "limits.syncSeconds"],
		[{ toolPermissions: { rules: { "bad name!": {} } } }, "toolPermissions.rules"],
		[{ toolPermissions: { rules: { refund: { roles: "admin" } } } }, "toolPermissions.rules.refund.roles"],
		[{ rag: { tenantField: "a b" } }, "rag.tenantField"],
		[{ unknownCheck: {} }, "unknownCheck"],
		[[], "policy"],
	])("refuses %j naming %s", (input, field) => {
		expect(parseAiSecurityPolicy(input)).toEqual({ ok: false, field });
	});

	it("reads a damaged stored policy field by field", () => {
		const p = storedAiSecurityPolicy({ output: { mode: "enforce" }, limits: "garbage", rag: { mode: "nope" } });
		expect(p.output.mode).toBe("enforce");
		expect(p.limits.mode).toBe("monitor");
		expect(p.rag.mode).toBe("monitor");
	});

	it("validates app names", () => {
		expect(isAppName("support-bot")).toBe(true);
		expect(isAppName("")).toBe(false);
		expect(isAppName("a\nb")).toBe(false);
	});
});

describe("limit counters", () => {
	const now = Date.UTC(2026, 9, 29, 12, 0, 30);
	const minute = Math.floor(now / 60_000);
	const day = Math.floor(now / 86_400_000);
	const entry = (over: Record<string, unknown> = {}) => ({ scope: "user", tenantId: "acme", userId: "u1", minute, day, requests: 2, tokens: 100, costMicros: 5000, ...over });

	it("parses well-formed entries and skips windows that are not current", () => {
		expect(parseSyncEntries([entry(), entry({ minute: minute + 10 })], now)).toHaveLength(1);
		expect(parseSyncEntries([entry({ scope: "user", userId: undefined })], now)).toBeNull();
		expect(parseSyncEntries("x", now)).toBeNull();
		expect(parseSyncEntries([entry({ requests: -5 })], now)?.[0].requests).toBe(0);
	});

	it("adds deltas across processes and keys counters by keyed hash", async () => {
		const store = new MemoryCounterStore(() => now);
		const entries = parseSyncEntries([entry()], now)!;
		await syncCounters("cfg_a", "bot", entries, "secret", store);
		const totals = await syncCounters("cfg_a", "bot", entries, "secret", store);
		expect(totals[0]).toMatchObject({ requests: 4, tokens: 200, costMicros: 10000 });
		const other = await syncCounters("cfg_b", "bot", entries, "secret", store);
		expect(other[0].requests).toBe(2);
		const keys = Array.from((store as unknown as { values: Map<string, unknown> }).values.keys());
		expect(keys.join(" ")).not.toContain("u1");
		expect(keys.join(" ")).not.toContain("acme");
	});

	it("fails open with the SDK's own counts when the store is down", async () => {
		const broken: CounterStore = { add: async () => Promise.reject(new Error("down")) };
		const entries = parseSyncEntries([entry()], now)!;
		expect(await syncCounters("cfg_a", "bot", entries, "s", broken)).toEqual(entries);
	});
});

describe("event ingest", () => {
	const ev = (attrs: Record<string, unknown>, name = "shield360.ai_security.event") => ({ name, time: "2026-10-29T12:00:00Z", attrs });
	const base = { "shield360.ai_security.app": "bot", "shield360.ai_security.check": "output", "shield360.ai_security.kind": "pii" };

	it("keeps only AI security events with a known check and an app", () => {
		const out = prepareAiSecurityEvents(
			[ev(base), ev({ ...base, "shield360.ai_security.check": "other" }), ev(base, "shield360.guard.decision"), ev({ "shield360.ai_security.check": "output" }), null],
			{ hashTenants: false, hashKey: "k" }
		);
		expect(out).toHaveLength(1);
	});

	it("stores user ids only as keyed hashes, and drops them without a key", () => {
		const attrs = { ...base, "shield360.customer.tenant_id": "acme", "shield360.customer.user_id": "jane@acme.com" };
		const [hashed] = prepareAiSecurityEvents([ev(attrs)], { hashTenants: false, hashKey: "k" });
		const a = hashed.attrs as Record<string, string>;
		expect(a["shield360.customer.tenant_id"]).toBe("acme");
		expect(a["shield360.customer.user_id"]).toMatch(/^uh_[0-9a-f]{32}$/);
		const [noKey] = prepareAiSecurityEvents([ev(attrs)], { hashTenants: false });
		expect((noKey.attrs as Record<string, string>)["shield360.customer.user_id"]).toBeUndefined();
		const [unknown] = prepareAiSecurityEvents([ev(attrs)], { hashTenants: false, unknown: true });
		expect((unknown.attrs as Record<string, string>)["shield360.customer.tenant_id"]).toBeUndefined();
	});
});

describe("signed config", () => {
	it("is a JWS the SDK verifies with the public key it carries", () => {
		const { publicKey, privateKey } = generateKeyPairSync("ed25519");
		const jws = signJws(CONFIG_JWS_TYPE, { app: "bot", policy: {}, ver: 1, iat: 1, exp: 2 }, { keyId: "k1", privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
		const [h, b, sig] = jws.split(".");
		expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "EdDSA", typ: CONFIG_JWS_TYPE, kid: "k1" });
		expect(verify(null, Buffer.from(`${h}.${b}`), createPublicKey(publicKey.export({ type: "spki", format: "pem" })), Buffer.from(sig, "base64url"))).toBe(true);
	});
});
