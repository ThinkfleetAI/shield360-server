/**
 * @jest-environment node
 */
// SHIELD: Wazuh — the events as Wazuh receives them, the rules file that turns
// them into alerts, and delivery to the manager API: login and token reuse,
// one re-login on a refused token, 100 events a request, rate limits and
// refusals classified for retry, the address rules, the certificate name, and
// that no secret survives into an error.
import { guardEventToOcsf } from "@/lib/platform/siem/ocsf";
import { parseCreateInput } from "@/lib/platform/siem/config";
import { sendOnce, type ResolvedDestination, type SenderDeps } from "@/lib/platform/siem/senders";
import { clearWazuhTokens, wazuhBodies, type WazuhHttpRequest, type WazuhHttpResponse } from "@/lib/platform/siem/wazuh";
import { WAZUH_FIRST_RULE_ID, WAZUH_LEVELS, WAZUH_MAX_EVENT_BYTES, wazuhEventString, wazuhRuleId, wazuhRulesXml } from "@/lib/platform/siem/wazuh-rules";
import { SIEM_CATEGORIES, type SecurityEvent } from "@/lib/platform/siem/types";

// Made-up credentials, assembled so no secret-shaped literal sits in the source.
const PASSWORD = ["wazuh", "api", "pass", "word"].join("-");
const JWT = ["eyJhbGciOi", "fake", "token"].join(".");

const event = (i = 0): SecurityEvent =>
	guardEventToOcsf({ event_id: `e${i}`, occurred_ms: 1759060800000 + i, action: "block", kinds: "api_key", host_name: "ana-mac", user_name: "ana" }, { organisationId: "org_1" });

const PUBLIC = async () => [{ address: "93.184.216.34" }];
const PRIVATE = async () => [{ address: "10.0.0.5" }];
const OSS = { SHIELD360_EDITION: "oss" } as unknown as NodeJS.ProcessEnv;

const dest = (settings: Record<string, string> = {}): ResolvedDestination => ({
	id: "cdest00000000000009",
	organisationId: "org_1",
	type: "wazuh",
	settings: { host: "wazuh.example.com", port: "55000", username: "shield360-ingest", ...settings },
	secrets: { password: PASSWORD },
});

const ok = (data: unknown): WazuhHttpResponse => ({ status: 200, body: JSON.stringify({ data }) });
const LOGIN = ok({ token: JWT });
const ACCEPTED = ok({ total_affected_items: 1, total_failed_items: 0 });

function fakeWazuh(responses: WazuhHttpResponse[]) {
	const calls: WazuhHttpRequest[] = [];
	const wazuhRequest = async (request: WazuhHttpRequest) => {
		calls.push(request);
		return responses.length > 1 ? responses.shift()! : responses[0];
	};
	return { calls, deps: { lookup: PUBLIC, env: OSS, wazuhRequest } as SenderDeps };
}

beforeEach(() => clearWazuhTokens());

describe("a Shield360 event in Wazuh", () => {
	it("carries the fields the rules match, its level and the OCSF body", () => {
		const parsed = JSON.parse(wazuhEventString(event()));
		expect(parsed.shield360).toMatchObject({ source: "shield360", id: expect.any(String), category: "data_protection", organisation_id: "org_1", host: "ana-mac", user: "ana" });
		expect(parsed.shield360.level).toBe(WAZUH_LEVELS[parsed.shield360.severity as keyof typeof WAZUH_LEVELS]);
		expect(parsed.ocsf.class_uid).toBeGreaterThan(0);
	});

	it("drops the OCSF body, then cuts the summary, rather than exceed what analysisd reads", () => {
		const big = { ...event(), ocsf: { ...event().ocsf, message: "x".repeat(WAZUH_MAX_EVENT_BYTES) } };
		const parsed = JSON.parse(wazuhEventString(big));
		expect(parsed.ocsf).toBeUndefined();
		const huge = { ...event(), summary: "y".repeat(WAZUH_MAX_EVENT_BYTES * 2) };
		const line = wazuhEventString(huge);
		expect(Buffer.byteLength(line)).toBeLessThan(WAZUH_MAX_EVENT_BYTES);
		expect(JSON.parse(line).shield360.summary).toHaveLength(2000);
	});

	it("goes 100 to a request", () => {
		const bodies = wazuhBodies(Array.from({ length: 250 }, (_, i) => event(i)));
		expect(bodies.map((b) => JSON.parse(b).events.length)).toEqual([100, 100, 50]);
		expect(typeof JSON.parse(bodies[0]).events[0]).toBe("string");
	});
});

describe("the rules file", () => {
	const xml = wazuhRulesXml({ generatedAt: "2026-11-04T00:00:00.000Z" });
	const ids = [...xml.matchAll(/<rule id="(\d+)"/g)].map((r) => Number(r[1]));

	it("has a unique ID for every rule, inside its block", () => {
		expect(new Set(ids).size).toBe(ids.length);
		expect(Math.min(...ids)).toBe(WAZUH_FIRST_RULE_ID);
		expect(Math.max(...ids)).toBeLessThanOrEqual(WAZUH_FIRST_RULE_ID + 99);
		// Base, test, and per category one rule plus three severities.
		expect(ids).toHaveLength(2 + SIEM_CATEGORIES.length * 4);
	});

	it("keys the base rule on the API location and the source field, and raises the level by severity", () => {
		expect(xml).toContain("<location>API-Webhook</location>");
		expect(xml).toContain('<field name="shield360.source">^shield360$</field>');
		expect(xml).toContain(`<rule id="${wazuhRuleId("data_protection", "high")}" level="12">`);
		expect(xml).toContain(`<if_sid>${wazuhRuleId("data_protection")}</if_sid>`);
		expect(wazuhRuleId("unknown")).toBeNull();
	});

	it("is balanced XML", () => {
		const opened = (xml.match(/<rule /g) || []).length;
		expect((xml.match(/<\/rule>/g) || []).length).toBe(opened);
		expect(xml.trim().endsWith("</group>")).toBe(true);
		expect(xml).not.toMatch(/<rule[^>]*>[^<]*&(?!amp;|lt;|gt;|quot;)/);
	});
});

describe("delivery to the manager API", () => {
	it("logs in with basic auth, then posts the events with the token", async () => {
		const { calls, deps } = fakeWazuh([LOGIN, ACCEPTED]);
		await sendOnce(dest(), [event()], deps);
		expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /security/user/authenticate", "POST /events"]);
		expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from(`shield360-ingest:${PASSWORD}`).toString("base64")}`);
		expect(calls[1].headers.Authorization).toBe(`Bearer ${JWT}`);
		expect(calls[1]).toMatchObject({ address: "93.184.216.34", port: 55000, host: "wazuh.example.com", certificateName: "wazuh.example.com" });
		expect(JSON.parse(calls[1].body!).events).toHaveLength(1);
	});

	it("reuses the token for the next run", async () => {
		const { calls, deps } = fakeWazuh([LOGIN, ACCEPTED]);
		await sendOnce(dest(), [event()], deps);
		await sendOnce(dest(), [event(1)], deps);
		expect(calls.filter((c) => c.path === "/security/user/authenticate")).toHaveLength(1);
	});

	it("logs in again once when the token is refused", async () => {
		const { calls, deps } = fakeWazuh([LOGIN, { status: 401, body: "{}" }, LOGIN, ACCEPTED]);
		await sendOnce(dest(), [event()], deps);
		expect(calls.map((c) => c.path)).toEqual(["/security/user/authenticate", "/events", "/security/user/authenticate", "/events"]);
	});

	it("checks the certificate against the stated name, and pins the CA", async () => {
		const ca = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
		const { calls, deps } = fakeWazuh([LOGIN, ACCEPTED]);
		await sendOnce(dest({ certificateName: "wazuh-manager", caCertificate: ca }), [event()], deps);
		expect(calls[0]).toMatchObject({ certificateName: "wazuh-manager", ca });
	});

	it("treats rate limits and server errors as worth retrying, refusals as not", async () => {
		const limited = fakeWazuh([LOGIN, { status: 429, body: "{}" }]);
		await expect(sendOnce(dest(), [event()], limited.deps)).rejects.toMatchObject({ retryable: true, status: 429, retryAfter: 60 });
		clearWazuhTokens();
		const down = fakeWazuh([LOGIN, { status: 503, body: "{}" }]);
		await expect(sendOnce(dest(), [event()], down.deps)).rejects.toMatchObject({ retryable: true, status: 503 });
		clearWazuhTokens();
		const forbidden = fakeWazuh([LOGIN, { status: 403, body: "{}" }]);
		await expect(sendOnce(dest(), [event()], forbidden.deps)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/event:ingest/) });
		clearWazuhTokens();
		const badLogin = fakeWazuh([{ status: 401, body: "{}" }]);
		await expect(sendOnce(dest(), [event()], badLogin.deps)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/user name or password/) });
	});

	it("sends again when Wazuh did not take every event", async () => {
		const { deps } = fakeWazuh([LOGIN, ok({ total_affected_items: 0, total_failed_items: 1 })]);
		await expect(sendOnce(dest(), [event()], deps)).rejects.toMatchObject({ retryable: true, message: expect.stringMatching(/did not take 1/) });
	});

	it("refuses a private address unless a self-hosted deployment allows it", async () => {
		const { calls, deps } = fakeWazuh([LOGIN, ACCEPTED]);
		await expect(sendOnce(dest(), [event()], { ...deps, lookup: PRIVATE })).rejects.toMatchObject({ retryable: false });
		expect(calls).toHaveLength(0);
		const allowed = { ...deps, lookup: PRIVATE, env: { ...OSS, SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true" } as unknown as NodeJS.ProcessEnv };
		await sendOnce(dest(), [event()], allowed);
		expect(calls[1].address).toBe("10.0.0.5");
	});

	it("never puts the password or the token into an error", async () => {
		const { deps } = fakeWazuh([{ status: 500, body: `oops ${PASSWORD} ${JWT}` }]);
		const err = await sendOnce(dest(), [event()], deps).catch((e: Error) => e);
		expect(String((err as Error).message)).not.toContain(PASSWORD);
		expect(String((err as Error).message)).not.toContain(JWT);
	});
});

describe("the destination's settings", () => {
	const base = { name: "Wazuh", type: "wazuh", categories: ["data_protection"], settings: { host: "wazuh.example.com", username: "shield360-ingest" }, secrets: { password: PASSWORD } };

	it("takes a host, the default port and an API user", () => {
		const [err, input] = parseCreateInput(base);
		expect(err).toBeNull();
		expect(input?.settings).toMatchObject({ host: "wazuh.example.com", port: "55000", username: "shield360-ingest" });
	});

	it("refuses a bad host, port, user name, CA or certificate name, and a missing password", () => {
		const bad = (settings: Record<string, string>) => parseCreateInput({ ...base, settings: { ...base.settings, ...settings } })[0];
		expect(bad({ host: "bad host!" })).toMatch(/not valid/);
		expect(bad({ port: "70000" })).toMatch(/not valid/);
		expect(bad({ username: "a b" })).toMatch(/not valid/);
		expect(bad({ caCertificate: "not a pem" })).toMatch(/not valid/);
		expect(bad({ certificateName: "bad name!" })).toMatch(/not valid/);
		expect(parseCreateInput({ ...base, secrets: {} })[0]).toMatch(/required/i);
	});
});
