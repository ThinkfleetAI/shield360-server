/**
 * @jest-environment node
 */
// The OCSF mappers: one snapshot per kind of event, stable ids, and — the
// point of the whole exercise — nothing sensitive in what leaves: no prompt
// text, no detected value, no secret, no command or search text.
import {
	auditEventToOcsf,
	exportableMetadata,
	gatewayDenialToOcsf,
	guardEventToOcsf,
	networkObservationToOcsf,
	stableEventId,
	testEvent,
	type AuditRow,
	type GuardRow,
	type NetworkRow,
} from "@/lib/platform/siem/ocsf";
import type { SecurityEvent } from "@/lib/platform/siem/types";

const CTX = { organisationId: "org_1", projectId: "proj_1", databaseConfigId: "cfg_1", environment: "production" };

// Values that must never appear in an exported event. Built by concatenation
// so no secret-shaped literal sits in the source.
const RAW_VALUE = ["4111", "1111", "1111", "1111"].join("-");
const RAW_KEY = "sk-" + "live-" + "a".repeat(32);
const PROMPT = "please summarize the merger memo for ACME";
const COMMAND = `curl -H 'Authorization: Bearer ${RAW_KEY}' https://api.example`;
const SEARCH = "find payroll exports for everyone";

const guardRow = (action: string): GuardRow => ({
	event_id: `evt-${action}`,
	occurred_ms: 1759060800123,
	ingested_s: 1759060805,
	action,
	source: "coding_agent",
	client: "claude-code",
	target: "tool_input",
	kinds: "credit_card,api_key",
	tool: "Bash",
	hook_event: "PreToolUse",
	guard_name: "shield360-guard",
	session_id: "sess-1",
	model: "claude-sonnet",
	findings: JSON.stringify([
		{ kind: "credit_card", masked: "****-****-****-1111", fingerprint: "0123456789abcdef", value: RAW_VALUE },
		{ kind: "api_key", masked: "sk-...aaaa", fingerprint: "fedcba9876543210", raw: RAW_KEY },
	]),
	user_name: "ana",
	host_name: "ana-mac",
	os_type: "darwin",
	environment: "production",
	// Columns the mapper must ignore even if a query ever selected them.
	...({ subject: COMMAND, prompt: PROMPT } as object),
});

const auditRow = (over: Partial<AuditRow> = {}): AuditRow => ({
	id: "cauditrow000000000001",
	organisationId: "org_1",
	databaseConfigId: null,
	category: "change",
	action: "api-key.create",
	outcome: "success",
	actorType: "user",
	actorId: "user_1",
	actorEmail: "ana@acme.test",
	targetType: "api-key",
	targetId: "key_1",
	method: "POST",
	path: "/api/api-key",
	status: 200,
	ip: "203.0.113.7",
	userAgent: "Mozilla/5.0",
	metadata: { filter: "all", password: RAW_KEY, nested: { token: RAW_KEY, ok: true }, prompt: PROMPT },
	createdAt: new Date("2026-09-28T10:00:00.000Z"),
	...over,
});

const networkRow: NetworkRow = {
	row_key: "1234567890123",
	ingested_s: 1759060805,
	first_seen_ms: 1759060000000,
	last_seen_ms: 1759060600000,
	process: "python3",
	process_path: "/usr/local/bin/python3",
	pid: 4242,
	os_user: "ana",
	provider: "openai",
	samples: 12,
	key_fingerprints: JSON.stringify([
		{ provider: "openai", variable: "OPENAI_API_KEY", hintHash: "0123456789abcdef", shapeHash: "fedcba9876543210" },
		// From a collector that predates hashing: never exported.
		{ provider: "openai", variable: "OPENAI_API_KEY", hint: "sk-...aaaa", last4: "aaaa" },
		{ provider: "openai", variable: "LEAKED", hint: RAW_KEY },
	]),
	user_name: "ana",
	host_name: "ana-mac",
	os_type: "darwin",
	environment: "production",
};

const gatewayRow = {
	id: "8a6e0804-2bd0-4672-b79d-d97027f9071a",
	created_ms: 1759060800456,
	agent_id: "agent_1",
	agent_name: "support-bot",
	method: "call_tool",
	tool: "hr.export_payroll",
	resource_kind: "tool_resource",
	resource_id: "res_1",
	outcome: "denied",
	...({ query: SEARCH, error: `denied: ${RAW_KEY}` } as object),
};

const all = (): SecurityEvent[] => [
	guardEventToOcsf(guardRow("block"), CTX),
	guardEventToOcsf(guardRow("redact"), CTX),
	guardEventToOcsf(guardRow("warn"), CTX),
	auditEventToOcsf(auditRow(), CTX),
	auditEventToOcsf(auditRow({ id: "cauditrow000000000002", category: "access", action: "compliance.data-protection.export", method: "POST" }), CTX),
	auditEventToOcsf(auditRow({ id: "cauditrow000000000003", category: "auth", action: "auth.sign-in", outcome: "failed", metadata: { reason: "invalid_credentials" } }), CTX),
	networkObservationToOcsf(networkRow, CTX),
	gatewayDenialToOcsf(gatewayRow, CTX),
	testEvent({ organisationId: "org_1" }, "dest_1", 1759060800000),
];

describe("OCSF mapping", () => {
	it.each([
		["guard block", () => guardEventToOcsf(guardRow("block"), CTX)],
		["guard redact", () => guardEventToOcsf(guardRow("redact"), CTX)],
		["guard warn", () => guardEventToOcsf(guardRow("warn"), CTX)],
		["audit change", () => auditEventToOcsf(auditRow(), CTX)],
		["audit access", () => auditEventToOcsf(auditRow({ category: "access", action: "compliance.data-protection.export" }), CTX)],
		["audit denied", () => auditEventToOcsf(auditRow({ outcome: "denied", status: 403, method: "DELETE", action: "api-key.delete" }), CTX)],
		["failed sign-in", () => auditEventToOcsf(auditRow({ category: "auth", action: "auth.sign-in", outcome: "failed", metadata: { reason: "invalid_credentials" } }), CTX)],
		["shadow AI network observation", () => networkObservationToOcsf(networkRow, CTX)],
		["agent gateway denial", () => gatewayDenialToOcsf(gatewayRow, CTX)],
		["test event", () => testEvent({ organisationId: "org_1" }, "dest_1", 1759060800000)],
	])("maps a %s", (_name, build) => {
		expect(build()).toMatchSnapshot();
	});

	it("uses the OCSF class each kind of event belongs to", () => {
		const classes = all().map((e) => [e.kind, e.ocsf.class_uid, e.ocsf.type_uid]);
		expect(classes).toEqual([
			["guard.blocked", 2004, 200401],
			["guard.redacted", 2004, 200401],
			["guard.warned", 2004, 200401],
			["audit.change.success", 6003, 600301],
			["audit.access.success", 6003, 600302],
			["auth.sign_in.failed", 3002, 300201],
			["shadow_ai.network", 4001, 400106],
			["agent_gateway.denied", 2004, 200401],
			["shield360.test", 2004, 200401],
		]);
	});

	it("says what a guard did in OCSF's action and disposition", () => {
		const [block, redact, warn] = all();
		expect([block.ocsf.action, block.ocsf.disposition, block.ocsf.severity]).toEqual(["Denied", "Blocked", "High"]);
		expect([redact.ocsf.action, redact.ocsf.disposition, redact.ocsf.severity]).toEqual(["Modified", "Corrected", "Medium"]);
		expect([warn.ocsf.action, warn.ocsf.disposition, warn.ocsf.severity]).toEqual(["Observed", "Detected", "Low"]);
	});

	// SHIELD: the browser extension reports outcomes ("blocked"), not verbs.
	it("maps browser-extension outcomes rather than reading them as warnings", () => {
		const row = (action: string): GuardRow => ({
			...guardRow(action),
			source: "extension",
			client: "chatgpt-web",
			policy_version: "0123456789abcdef",
			override_reason: "customer asked for it",
		});
		const blocked = guardEventToOcsf(row("blocked"), CTX);
		expect([blocked.ocsf.action, blocked.ocsf.disposition, blocked.ocsf.severity]).toEqual(["Denied", "Blocked", "High"]);
		expect(guardEventToOcsf(row("redacted"), CTX).ocsf.action).toBe("Modified");
		const sent = guardEventToOcsf(row("warned-sent"), CTX);
		expect([sent.ocsf.action, sent.ocsf.disposition]).toEqual(["Allowed", "Allowed"]);
		expect((sent.ocsf.finding_info as { data_sources: string[] }).data_sources).toEqual(["Shield360 browser extension"]);
		expect((sent.ocsf.unmapped as { shield360: Record<string, unknown> }).shield360).toMatchObject({
			policy_version: "0123456789abcdef",
			override_reason: "customer asked for it",
		});
	});

	// SHIELD: the AI proxy (`shield360 proxy serve`) names itself as the data source.
	it("names the AI proxy as the data source of its guard events", () => {
		const row: GuardRow = { ...guardRow("blocked"), source: "proxy", client: "openai-api", policy_version: "fedcba9876543210" };
		const event = guardEventToOcsf(row, CTX);
		expect((event.ocsf.finding_info as { data_sources: string[] }).data_sources).toEqual(["Shield360 AI proxy"]);
		expect([event.ocsf.action, event.ocsf.disposition]).toEqual(["Denied", "Blocked"]);
		expect((event.ocsf.unmapped as { shield360: Record<string, unknown> }).shield360).toMatchObject({ source: "proxy", client: "openai-api" });
	});

	it("gives each source record a stable id, different across tenants and sources", () => {
		expect(guardEventToOcsf(guardRow("block"), CTX).id).toBe(guardEventToOcsf(guardRow("block"), CTX).id);
		expect(guardEventToOcsf(guardRow("block"), CTX).id).not.toBe(guardEventToOcsf(guardRow("block"), { ...CTX, databaseConfigId: "cfg_2" }).id);
		expect(stableEventId("guard", "t", "1")).not.toBe(stableEventId("audit", "t", "1"));
		expect(stableEventId("guard", "t", "1")).toMatch(/^s360-[0-9a-f]{32}$/);
		for (const e of all()) expect(e.ocsf.metadata.uid).toBe(e.id);
	});

	it("never exports prompt text, detected values, secrets, commands or search text", () => {
		const out = JSON.stringify(all());
		for (const forbidden of [RAW_VALUE, RAW_KEY, PROMPT, COMMAND, SEARCH]) {
			expect([forbidden, out.includes(forbidden)]).toEqual([forbidden, false]);
		}
		// No field that could carry content, anywhere in the tree.
		const keys = new Set<string>();
		const walk = (v: unknown) => {
			if (Array.isArray(v)) v.forEach(walk);
			else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (keys.add(k), walk(x));
		};
		walk(all());
		for (const key of ["prompt", "content", "subject", "value", "raw", "query", "password", "token", "secret", "args", "arguments", "result", "body"]) {
			expect([key, keys.has(key)]).toEqual([key, false]);
		}
	});

	it("keeps only the type, token and fingerprint of what a guard found, never a stored partial", () => {
		const evidences = guardEventToOcsf(guardRow("block"), CTX).ocsf.evidences as { data: Record<string, unknown> }[];
		expect(evidences.map((e) => e.data)).toEqual([
			{ kind: "credit_card", masked: "[credit_card:fp_01234567]", fingerprint: "0123456789abcdef" },
			{ kind: "api_key", masked: "[api_key:fp_fedcba98]", fingerprint: "fedcba9876543210" },
		]);
		expect(JSON.stringify(evidences)).not.toMatch(/1111|aaaa/);
	});

	it("exports keys as hint fingerprint tokens only, never a character of a key", () => {
		const event = networkObservationToOcsf(networkRow, CTX);
		const hints = (event.ocsf.unmapped as { shield360: { key_hints: unknown[] } }).shield360.key_hints;
		expect(hints).toEqual([{ provider: "openai", variable: "OPENAI_API_KEY", fingerprint: "[key_hint:fp_01234567]" }]);
		expect(JSON.stringify(event)).not.toMatch(/aaaa|sk-\.\.\./);
	});

	it("re-checks audit metadata on the way out", () => {
		expect(exportableMetadata({ filter: "x", apiKey: "k", credentials: "c", nested: { secret: "s", ok: 1 }, list: [1] })).toEqual({
			filter: "x",
			nested: { ok: 1 },
		});
		expect(exportableMetadata(null)).toBeUndefined();
	});

	it("marks a failed sign-in as a failed Logon with the source address", () => {
		const e = auditEventToOcsf(auditRow({ category: "auth", action: "auth.sign-in", outcome: "failed" }), CTX);
		expect(e.category).toBe("authentication");
		expect(e.ocsf).toMatchObject({ activity_name: "Logon", status: "Failure", status_id: 2, src_endpoint: { ip: "203.0.113.7" } });
	});
});
