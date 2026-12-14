/**
 * @jest-environment node
 *
 * SHIELD: content capture — ingest. Whatever Edge sends: nothing is stored
 * while capture is off; each mode keeps what it says; bodies are cut to the
 * cap and non-text bodies keep their type and size; credentials go only to
 * the credential store (encrypted, one row per credential however many
 * requests carried it) and never into the stored contents; with "Store
 * credentials" off they are scrubbed as everywhere else; and nothing about a
 * request or a credential is logged.
 */
process.env.NEXTAUTH_SECRET = "test-only-encryption-secret";

const upsert = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { capturedCredential: { upsert: (...a: unknown[]) => upsert(...a) } } }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
const capturePolicyFor = jest.fn();
jest.mock("@/lib/platform/capture/store", () => ({ capturePolicyFor: (...a: unknown[]) => capturePolicyFor(...a) }));
const contentPolicyFor = jest.fn();
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: (...a: unknown[]) => contentPolicyFor(...a),
	configuredLogRetention: async () => ({ explicit: false, hours: 730 }),
}));
jest.mock("@/lib/platform/collector/policy", () => ({ getGuardFingerprintKey: async (tenant: string) => `fingerprint-key-of-${tenant}` }));

import { DEFAULT_CONTENT_CAPTURE, type ContentCaptureSettings } from "@/lib/platform/capture/model";
import { EDGE_CAPTURE_EVENT, ingestEdgeCaptures, parseCaptureEvent, splitCaptureEvents } from "@/lib/platform/capture/ingest";
import { resetCredentialCache } from "@/lib/platform/capture/credentials";
import { decryptValue } from "@/utils/crypto";
import { fingerprintValue, tokenFor } from "@/lib/platform/retention/sensitive";
import { DEFAULT_DATA_RETENTION } from "@/lib/platform/retention/model";
import { SCHEMA_BY_EVENT } from "@/lib/platform/collector/schema";

const TENANT = "cfg_a";
// Built at run time so no scanner reads them as real credentials.
const BEARER = ["live", "bearer", "value", "9f8e7d6c5b4a"].join("-");
const API_KEY = "gh" + "p_" + "Q".repeat(36);
const PASSWORD = ["hunter", "two", "2026"].join("-");
const COOKIE = ["sess", "abc123def456"].join("-");
const EMAIL = "jo.home@personal-mail.example";

let rows: Record<string, unknown>[] = [];
const insert = jest.fn(async (r: Record<string, unknown>[]) => {
	rows = r;
});

function setting(s: Partial<ContentCaptureSettings>) {
	capturePolicyFor.mockResolvedValue({ tenantId: TENANT, organisationId: "org_a", settings: { ...DEFAULT_CONTENT_CAPTURE, ...s } });
}

function capture(over: Record<string, unknown> = {}, id = "req-0001") {
	return {
		name: EDGE_CAPTURE_EVENT,
		time: "2026-11-08T12:00:00.000Z",
		attrs: {
			"shield360.capture.version": "1",
			"shield360.capture.request_id": id,
			"shield360.capture.trace_id": "0123456789abcdef0123456789abcdef",
			"shield360.capture.span_id": "0123456789abcdef",
			"shield360.capture.route": "web",
			"shield360.capture.method": "POST",
			"shield360.capture.path": "/login?next=/home",
			"shield360.capture.status": 200,
			"shield360.capture.request.headers": JSON.stringify([
				["authorization", `Bearer ${BEARER}`],
				["cookie", `sid=${COOKIE}; theme=dark`],
				["x-api-key", API_KEY],
				["x-contact", EMAIL],
			]),
			"shield360.capture.request.body": JSON.stringify({ user: "ada", password: PASSWORD, email: EMAIL }),
			"shield360.capture.request.content_type": "application/json",
			"shield360.capture.request.size": 80,
			"shield360.capture.response.headers": JSON.stringify([["set-cookie", `session=${COOKIE}; Path=/; HttpOnly`]]),
			"shield360.capture.response.body": `{"ok":true,"token":"Bearer ${BEARER}"}`,
			"shield360.capture.response.content_type": "application/json",
			"shield360.capture.response.size": 50,
			...over,
		},
	};
}

const run = (events: unknown[]) => ingestEdgeCaptures({ events: events as never, tenantId: TENANT, collectorId: "dev_edge" }, { insert, now: new Date("2026-11-08T12:00:01Z") });
const stored = () => JSON.stringify(rows);

beforeEach(() => {
	rows = [];
	insert.mockClear();
	upsert.mockReset();
	upsert.mockImplementation(async ({ create }: { create: { kind: string; fingerprint: string } }) => ({ id: `cred${create.kind}${create.fingerprint.slice(0, 6)}` }));
	resetCredentialCache();
	contentPolicyFor.mockResolvedValue({ tenantId: TENANT, organisationId: "org_a", settings: { ...DEFAULT_DATA_RETENTION }, credentials: {} });
});

describe("off by default", () => {
	it("stores nothing, whatever Edge sends", async () => {
		setting({});
		const out = await run([capture({ "shield360.capture.flagged": true, "shield360.capture.rules": "waf.matched" })]);
		expect(out).toEqual({ accepted: 0, withheld: 1, credentials: 0 });
		expect(insert).not.toHaveBeenCalled();
		expect(upsert).not.toHaveBeenCalled();
	});
	it("stores nothing when the setting cannot be read", async () => {
		capturePolicyFor.mockResolvedValue({ tenantId: TENANT, organisationId: null, settings: { ...DEFAULT_CONTENT_CAPTURE, mode: "all" }, fallback: true });
		expect((await run([capture()])).accepted).toBe(0);
	});
	it("is not a record any other ingest knows", () => {
		expect(SCHEMA_BY_EVENT.has(EDGE_CAPTURE_EVENT)).toBe(false);
		const { captures, rest } = splitCaptureEvents([{ name: EDGE_CAPTURE_EVENT }, { name: "shield360.guard.decision" }]);
		expect(captures).toHaveLength(1);
		expect(rest).toHaveLength(1);
	});
});

describe("modes, enforced at ingest", () => {
	it("security_events keeps only requests with a rule match, whatever Edge claims", async () => {
		setting({ mode: "security_events" });
		const out = await run([capture({}, "req-clean-01"), capture({ "shield360.capture.flagged": true }, "req-noruled"), capture({ "shield360.capture.flagged": true, "shield360.capture.rules": "waf.matched" }, "req-hit-0001")]);
		expect(out.accepted).toBe(1);
		expect(rows.map((r) => r.request_id)).toEqual(["req-hit-0001"]);
		expect(rows[0]).toMatchObject({ flagged: 1, rules: "waf.matched", database_config_id: TENANT, collector_id: "dev_edge" });
	});
	it("sampled keeps the sample by request id, and rule matches", async () => {
		setting({ mode: "sampled", samplePercent: 74 });
		expect((await run([capture({}, "req-0001")])).accepted).toBe(1);
		setting({ mode: "sampled", samplePercent: 73 });
		expect((await run([capture({}, "req-0001")])).accepted).toBe(0);
		expect((await run([capture({ "shield360.capture.flagged": true, "shield360.capture.rules": "deception.hit" }, "req-0001")])).accepted).toBe(1);
	});
	it("all keeps every request", async () => {
		setting({ mode: "all" });
		expect((await run([capture({}, "req-0001"), capture({}, "req-0002")])).accepted).toBe(2);
	});
	it("drops records that are not version-1 captures", async () => {
		setting({ mode: "all" });
		const out = await run([capture({ "shield360.capture.version": "2" }), capture({ "shield360.capture.request_id": "bad id" }), { name: "other", attrs: {} }]);
		expect(out).toMatchObject({ accepted: 0, withheld: 3 });
		expect(parseCaptureEvent({ name: EDGE_CAPTURE_EVENT, attrs: null })).toBeNull();
	});
});

describe("bodies", () => {
	it("are cut again to the cap, whatever Edge sent", async () => {
		setting({ mode: "all", bodyBytes: 10 });
		await run([capture({ "shield360.capture.request.body": "0123456789abcdef", "shield360.capture.request.content_type": "text/plain" })]);
		expect(rows[0]).toMatchObject({ request_body: "0123456789", request_truncated: 1 });
	});
	it("keep only type and size when they are not text, and nothing at zero bytes", async () => {
		setting({ mode: "all" });
		await run([capture({ "shield360.capture.request.body": "\u0000\u0001PNG", "shield360.capture.request.content_type": "image/png", "shield360.capture.request.size": 4 })]);
		expect(rows[0]).toMatchObject({ request_body: "", request_omitted: "binary", request_content_type: "image/png", request_size: 4 });
		setting({ mode: "all", bodyBytes: 0 });
		await run([capture()]);
		expect(rows[0]).toMatchObject({ request_body: "", response_body: "" });
		expect(String(rows[0].request_headers)).toContain("authorization");
	});
	it("have personal data masked as the Data retention setting asks", async () => {
		setting({ mode: "all" });
		await run([capture()]);
		expect(stored()).not.toContain(EMAIL);
		contentPolicyFor.mockResolvedValue({ tenantId: TENANT, organisationId: "org_a", settings: { ...DEFAULT_DATA_RETENTION, keepKinds: ["email"] }, credentials: {} });
		await run([capture()]);
		expect(stored()).toContain(EMAIL);
	});
});

describe("credentials with Store credentials on", () => {
	beforeEach(() => setting({ mode: "all", storeCredentials: true }));

	it("go only to the store, encrypted, and the contents keep their tokens and references", async () => {
		const out = await run([capture()]);
		const text = stored();
		for (const secret of [BEARER, API_KEY, PASSWORD, COOKIE]) expect(text).not.toContain(secret);
		const values = upsert.mock.calls.map(([arg]) => arg.create.value as string);
		expect(values.every((v) => v.startsWith("enc:v1:"))).toBe(true);
		const plain = values.map((v) => decryptValue(v, { logErrors: false }));
		for (const secret of [BEARER, API_KEY, PASSWORD, COOKIE]) expect(plain.some((p) => p.endsWith(secret))).toBe(true);
		for (const v of values) for (const secret of [BEARER, API_KEY, PASSWORD, COOKIE]) expect(v).not.toContain(secret);
		const key = "fingerprint-key-of-cfg_a";
		const token = tokenFor("token", fingerprintValue(key, "token", BEARER));
		expect(text).toContain(`Bearer ${token}`);
		const refs = JSON.parse(String(rows[0].credential_refs));
		expect(refs).toEqual(expect.arrayContaining([expect.objectContaining({ token, kind: "token" })]));
		expect(out.credentials).toBe(refs.length);
	});

	it("are deduplicated: one row per credential however many requests carried it", async () => {
		await run([capture({}, "req-0001"), capture({}, "req-0002"), capture({}, "req-0003")]);
		const keys = upsert.mock.calls.map(([arg]) => `${arg.where.databaseConfigId_kind_fingerprint.kind}:${arg.where.databaseConfigId_kind_fingerprint.fingerprint}`);
		expect(new Set(keys).size).toBe(keys.length);
		// The bearer token appears in a header and a body, in three requests: one row.
		expect(upsert.mock.calls.filter(([arg]) => arg.create.kind === "token")).toHaveLength(1);
		// A later batch only touches a row it has not seen lately.
		upsert.mockClear();
		await run([capture({}, "req-0004")]);
		expect(upsert).not.toHaveBeenCalled();
	});

	it("are keyed per environment: the same secret elsewhere is a different fingerprint", async () => {
		const a = fingerprintValue("fingerprint-key-of-cfg_a", "token", BEARER);
		const b = fingerprintValue("fingerprint-key-of-cfg_b", "token", BEARER);
		expect(a).not.toEqual(b);
		await run([capture()]);
		for (const [arg] of upsert.mock.calls) expect(arg.where.databaseConfigId_kind_fingerprint.databaseConfigId).toBe(TENANT);
	});
});

describe("credentials with Store credentials off", () => {
	it("are scrubbed as today: nothing stored, the kind alone kept", async () => {
		setting({ mode: "all", storeCredentials: false });
		await run([capture()]);
		expect(upsert).not.toHaveBeenCalled();
		const text = stored();
		for (const secret of [BEARER, API_KEY, PASSWORD, COOKIE]) expect(text).not.toContain(secret);
		expect(text).toContain("Bearer [token]");
		expect(text).toContain("[api_key]");
		expect(rows[0].credential_refs).toBe("");
	});
	it("carry a fingerprint where sensitive values are stored, as every other store", async () => {
		setting({ mode: "all", storeCredentials: false });
		contentPolicyFor.mockResolvedValue({ tenantId: TENANT, organisationId: "org_a", settings: { ...DEFAULT_DATA_RETENTION, storeSensitiveValues: true }, credentials: { fingerprintKey: "k" } });
		await run([capture()]);
		expect(stored()).toContain(tokenFor("token", fingerprintValue("k", "token", BEARER)));
		expect(upsert).not.toHaveBeenCalled();
	});
});

describe("logging", () => {
	it("never logs a request or a credential, including on failure", async () => {
		const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => jest.spyOn(console, k).mockImplementation(() => undefined));
		setting({ mode: "all", storeCredentials: true });
		await run([capture()]);
		const failing = jest.fn(async () => {
			throw new Error("Insert into shield360_edge_captures failed");
		});
		await expect(ingestEdgeCaptures({ events: [capture()] as never, tenantId: TENANT, collectorId: "dev_edge" }, { insert: failing })).rejects.toThrow(/failed$/);
		await expect(ingestEdgeCaptures({ events: [capture()] as never, tenantId: TENANT, collectorId: "dev_edge" }, { insert: failing })).rejects.not.toThrow(new RegExp(BEARER));
		const logged = JSON.stringify(spies.map((s) => s.mock.calls));
		for (const secret of [BEARER, API_KEY, PASSWORD, COOKIE]) expect(logged).not.toContain(secret);
		spies.forEach((s) => s.mockRestore());
	});
});
