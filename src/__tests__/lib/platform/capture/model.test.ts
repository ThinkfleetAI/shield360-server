/**
 * @jest-environment node
 *
 * SHIELD: content capture — the setting: off by default, each mode, an
 * environment can only capture less, the hard limits, what needs confirming
 * and the owner-level permission, and the sample both sides agree on.
 */
import {
	captureFromRow,
	captureOverrideFromRow,
	DEFAULT_CONTENT_CAPTURE,
	effectiveCapture,
	MAX_CAPTURE_BODY_BYTES,
	MAX_CREDENTIAL_DAYS,
	parseContentCapture,
	sampleHit,
	shouldCapture,
	storesCredentials,
	validateCaptureOverride,
	widenedCaptureKeys,
	widensCredentials,
	type ContentCaptureSettings,
} from "@/lib/platform/capture/model";
import { edgeCapturePolicy } from "@/lib/platform/capture/edge-policy";

const org = (s: Partial<ContentCaptureSettings>): ContentCaptureSettings => ({ ...DEFAULT_CONTENT_CAPTURE, ...s });

describe("defaults", () => {
	it("captures nothing and keeps no credentials", () => {
		expect(DEFAULT_CONTENT_CAPTURE).toEqual({ mode: "off", samplePercent: 10, bodyBytes: 16 * 1024, storeCredentials: false, credentialDays: 7 });
		expect(captureFromRow(null)).toEqual(DEFAULT_CONTENT_CAPTURE);
		expect(captureFromRow({ captureMode: "bogus", storeCredentials: "yes", captureBodyBytes: 10 ** 9, credentialRetentionDays: 365 })).toEqual(DEFAULT_CONTENT_CAPTURE);
		expect(shouldCapture(DEFAULT_CONTENT_CAPTURE, { flagged: true, requestId: "req-0001" })).toBe(false);
		expect(edgeCapturePolicy(DEFAULT_CONTENT_CAPTURE)).toBeUndefined();
	});
	it("never keeps credentials while nothing is captured", () => {
		expect(storesCredentials(org({ storeCredentials: true }))).toBe(false);
		expect(effectiveCapture(org({ storeCredentials: true })).storeCredentials).toBe(false);
	});
	it("hard limits: 64 KB bodies and 30 days for credentials", () => {
		expect(MAX_CAPTURE_BODY_BYTES).toBe(65536);
		expect(MAX_CREDENTIAL_DAYS).toBe(30);
		expect(parseContentCapture({ bodyBytes: 65537 }).ok).toBe(false);
		expect(parseContentCapture({ credentialDays: 31 }).ok).toBe(false);
		expect(parseContentCapture({ samplePercent: 0 }).ok).toBe(false);
		expect(parseContentCapture({ mode: "everything" }).ok).toBe(false);
		expect(parseContentCapture("nope").ok).toBe(false);
	});
});

describe("modes", () => {
	const clean = { flagged: false, requestId: "req-0001" };
	const hit = { flagged: true, requestId: "req-0001" };
	it("security_events keeps rule matches only", () => {
		expect(shouldCapture(org({ mode: "security_events" }), clean)).toBe(false);
		expect(shouldCapture(org({ mode: "security_events" }), hit)).toBe(true);
	});
	it("sampled keeps rule matches and the sample", () => {
		// FNV-1a("req-0001") % 100 = 73, pinned in cli/internal/edge/platform_capture_test.go too.
		expect(shouldCapture(org({ mode: "sampled", samplePercent: 74 }), clean)).toBe(true);
		expect(shouldCapture(org({ mode: "sampled", samplePercent: 73 }), clean)).toBe(false);
		expect(shouldCapture(org({ mode: "sampled", samplePercent: 1 }), hit)).toBe(true);
	});
	it("all keeps every request", () => {
		expect(shouldCapture(org({ mode: "all" }), clean)).toBe(true);
	});
	it("samples by request id the way Edge does", () => {
		expect(sampleHit("4f9c2a7e1b3d5f60", 56)).toBe(true);
		expect(sampleHit("4f9c2a7e1b3d5f60", 55)).toBe(false);
		expect(sampleHit("anything", 100)).toBe(true);
		expect(sampleHit("anything", 0)).toBe(false);
		expect(sampleHit("", 50)).toBe(false);
	});
	it("tells Edge only what it needs", () => {
		expect(edgeCapturePolicy(org({ mode: "sampled", samplePercent: 5, storeCredentials: true }))).toEqual({ mode: "sampled", samplePercent: 5, bodyBytes: 16384, credentials: true });
	});
});

describe("an environment can only capture less", () => {
	const o = org({ mode: "sampled", samplePercent: 20, bodyBytes: 8192, storeCredentials: true, credentialDays: 14 });
	it("refuses anything wider than the organization", () => {
		expect(validateCaptureOverride({ mode: "all" }, o)).toMatchObject({ ok: false, reason: "widens", key: "mode" });
		expect(validateCaptureOverride({ samplePercent: 50 }, o)).toMatchObject({ ok: false, reason: "widens", key: "samplePercent" });
		expect(validateCaptureOverride({ bodyBytes: 16384 }, o)).toMatchObject({ ok: false, reason: "widens", key: "bodyBytes" });
		expect(validateCaptureOverride({ credentialDays: 15 }, o)).toMatchObject({ ok: false, reason: "widens", key: "credentialDays" });
		expect(validateCaptureOverride({ storeCredentials: true }, org({ mode: "all" }))).toMatchObject({ ok: false, reason: "widens", key: "storeCredentials" });
		expect(validateCaptureOverride({ mode: "x" }, o)).toMatchObject({ ok: false, reason: "shape" });
		expect(validateCaptureOverride([], o)).toMatchObject({ ok: false, reason: "shape" });
	});
	it("accepts narrower values and drops equal ones", () => {
		expect(validateCaptureOverride({ mode: "security_events", bodyBytes: 0, storeCredentials: false, credentialDays: 14 }, o)).toEqual({
			ok: true,
			value: { mode: "security_events", bodyBytes: 0, storeCredentials: false },
		});
	});
	it("clamps on read, so an organization that narrows narrows everywhere", () => {
		const env = { mode: "all", samplePercent: 90, bodyBytes: 65536, storeCredentials: true, credentialDays: 30 } as const;
		expect(effectiveCapture(o, env)).toEqual({ mode: "sampled", samplePercent: 20, bodyBytes: 8192, storeCredentials: true, credentialDays: 14 });
		expect(effectiveCapture(org({}), env).mode).toBe("off");
		expect(effectiveCapture(o, { storeCredentials: false }).storeCredentials).toBe(false);
		expect(effectiveCapture(o, { mode: "off" })).toMatchObject({ mode: "off", storeCredentials: false });
		expect(captureOverrideFromRow({ captureMode: "all", storeCredentials: null, captureBodyBytes: -1 })).toEqual({ mode: "all" });
	});
});

describe("what needs confirming, and the owner", () => {
	it("lists what widens", () => {
		expect(widenedCaptureKeys(DEFAULT_CONTENT_CAPTURE, org({ mode: "security_events" }))).toEqual(["mode"]);
		expect(widenedCaptureKeys(org({ mode: "sampled", samplePercent: 5 }), org({ mode: "sampled", samplePercent: 6 }))).toEqual(["samplePercent"]);
		expect(widenedCaptureKeys(org({ mode: "all" }), org({ mode: "all", bodyBytes: 32768 }))).toEqual(["bodyBytes"]);
		expect(widenedCaptureKeys(org({ mode: "all" }), org({ mode: "all", storeCredentials: true }))).toEqual(["storeCredentials"]);
		expect(widenedCaptureKeys(org({ mode: "all" }), org({ mode: "security_events" }))).toEqual([]);
	});
	it("needs the owner-level permission to start keeping credentials, keep them longer or from more requests", () => {
		const on = org({ mode: "security_events", storeCredentials: true });
		expect(widensCredentials(org({ mode: "security_events" }), on)).toBe(true);
		expect(widensCredentials(on, { ...on, credentialDays: 8 })).toBe(true);
		expect(widensCredentials(on, { ...on, mode: "all" })).toBe(true);
		expect(widensCredentials(on, { ...on, credentialDays: 3 })).toBe(false);
		expect(widensCredentials(on, { ...on, storeCredentials: false })).toBe(false);
		expect(widensCredentials(org({ mode: "security_events" }), org({ mode: "all" }))).toBe(false);
	});
});
