// SHIELD: data retention — this organisation stores everything guards report,
// so these tests see ingest's own rules (lengths, allowlists) rather than
// the retention ones (lib/platform/retention, tested there).
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async (tenantId: string) => ({
		tenantId,
		organisationId: null,
		settings: { storeContent: true, storeToolContent: true, storeSensitiveValues: true, storeFreeText: true, maskPii: false },
		contentCapture: "full",
	})),
}));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import {
	buildGuardEventsCsv,
	getGuardEventDetail,
	getGuardEventsReport,
	parseFilters,
} from "@/lib/platform/compliance/guard-events";

const read = intelligenceDataCollector as jest.Mock;
const insert = connectorDataCollector as jest.Mock;
const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-19T00:00:00Z") };

beforeEach(() => {
	jest.clearAllMocks();
	read.mockResolvedValue({ data: [], err: null });
	insert.mockResolvedValue({ err: null });
});

const queries = () => read.mock.calls.map(([params]) => params.query as string);

describe("guard events report", () => {
	it("scopes every query to the tenant", async () => {
		await getGuardEventsReport("tenant-a", window, {});
		expect(queries()).toHaveLength(6);
		for (const q of queries()) {
			expect(q).toContain("database_config_id = 'tenant-a'");
			expect(q).toContain(COLLECTOR_TABLES.guardEvents);
		}
		for (const [, , tenant] of read.mock.calls) expect(tenant).toBe("tenant-a");
	});

	it("refuses a query without a valid tenant", async () => {
		await expect(getGuardEventsReport("x' OR 1=1 --", window, {})).rejects.toThrow();
		expect(read).not.toHaveBeenCalled();
	});

	it("escapes filter values and drops unknown ones", async () => {
		const filters = parseFilters({ outcome: "exfiltrated", source: "anything", userName: "o'brien", kind: "ssn" });
		expect(filters.outcome).toBeUndefined();
		expect(filters.source).toBeUndefined();
		await getGuardEventsReport("tenant-a", window, filters);
		expect(queries()[0]).toContain("user_name = 'o\\'brien'");
		expect(queries()[0]).toContain("has(splitByChar(',', kinds), 'ssn')");
	});

	it("exports CSV with formula cells defused", async () => {
		read.mockResolvedValue({
			data: [{ event_id: "e1", occurred: "2026-09-18 10:00:00.000", outcome: "blocked", source: "sdk", client: "=HYPERLINK(1)", target: "preflight", kinds: "ssn,api_key", tool: "", user_name: "ana", host_name: "mac", environment: "prod", session_id: "", model: "", guard_name: "pii" }],
			err: null,
		});
		const csv = await buildGuardEventsCsv("tenant-a", window, {});
		expect(csv).toContain("App (SDK)");
		expect(csv).toContain("ssn; api_key");
		expect(csv).toContain("'=HYPERLINK(1)");
	});
});

describe("guard event ingest", () => {
	it("writes the tenant from the caller, never from the payload", async () => {
		await ingestCollectorEvents({
			events: [
				{
					name: COLLECTOR_EVENTS.guardDecision,
					time: "2026-09-18T10:00:00.000Z",
					attrs: {
						"shield360.guard.event_id": "abc",
						"shield360.guard.action": "block",
						"shield360.guard.kinds": "ssn",
						database_config_id: "someone-else",
					},
				},
			],
			resource: { "host.name": "mac", "user.name": "ana" },
			tenantId: "tenant-a",
			collectorId: "col-1",
		});
		const call = insert.mock.calls.find(([params]) => params.table === COLLECTOR_TABLES.guardEvents);
		const row = call?.[0]?.values?.[0];
		expect(row).toMatchObject({
			database_config_id: "tenant-a",
			collector_id: "col-1",
			event_id: "abc",
			action: "block",
			kinds: "ssn",
			host_name: "mac",
			user_name: "ana",
		});
	});
});

describe("event detail", () => {
	const row = (over: Record<string, unknown> = {}) => ({
		event_id: "e1", occurred: "2026-09-18 10:00:00.000", outcome: "blocked", source: "coding_agent", client: "claude-code",
		target: "prompt", kinds: "ssn", tool: "", user_name: "ana", host_name: "mac", environment: "", session_id: "s1",
		model: "", guard_name: "agent-guard", subject: "",
		findings: JSON.stringify([
			{ kind: "ssn", masked: "***-**-6789", fingerprint: "0123456789abcdef", value: "must not pass through" },
			{ kind: "ssn", masked: "***-**-1111", fingerprint: "x'); DROP TABLE t; --" },
		]),
		...over,
	});

	it("refuses malformed ids without querying", async () => {
		expect(await getGuardEventDetail("tenant-a", "x' OR 1=1")).toBeNull();
		expect(read).not.toHaveBeenCalled();
	});

	it("keeps only what a reviewer may see, and scopes every query", async () => {
		read.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("ARRAY JOIN")) {
				return { data: [{ fp: "0123456789abcdef", events: 4, blocked: 3, people: ["ana", "bo"], computers: ["mac"], first_seen: "2026-09-01", last_seen: "2026-09-18" }], err: null };
			}
			if (query.includes("event_id = 'e1'")) return { data: [row()], err: null };
			return { data: [], err: null };
		});
		const detail = await getGuardEventDetail("tenant-a", "e1");
		expect(detail?.event.findings).toEqual([
			// Rebuilt from kind and fingerprint: the stored partial is never shown.
			{ kind: "ssn", masked: "[ssn:fp_01234567]", fingerprint: "0123456789abcdef" },
			{ kind: "ssn", masked: "[ssn]", fingerprint: undefined },
		]);
		expect(JSON.stringify(detail)).not.toContain("***-**-");
		expect(JSON.stringify(detail)).not.toContain("must not pass through");
		expect(detail?.fingerprints[0]).toMatchObject({ events: 4, blocked: 3, people: ["ana", "bo"] });
		for (const q of queries()) expect(q).toContain("database_config_id = 'tenant-a'");
		expect(queries().join(" ")).not.toContain("DROP TABLE");
	});

	it("filters the report by a well-formed fingerprint only", async () => {
		expect(parseFilters({ fingerprint: "0123456789abcdef" }).fingerprint).toBe("0123456789abcdef");
		expect(parseFilters({ fingerprint: "zz' OR 1=1" }).fingerprint).toBeUndefined();
	});
});

// SHIELD: guard events from the browser extension.
describe("browser extension guard events", () => {
	const extensionRow = (over: Record<string, unknown> = {}) => ({
		event_id: "e9", occurred: "2026-09-18 10:00:00.000", outcome: "warned-sent", source: "extension", client: "chatgpt-web",
		target: "prompt", kinds: "email", tool: "", user_name: "ana@example.com", host_name: "browser:r1", environment: "", session_id: "",
		model: "", guard_name: "", subject: "", findings: "[]", policy_version: "0123456789abcdef", override_reason: "Customer asked for it",
		...over,
	});

	it("knows the extension's outcomes and source as filters", () => {
		for (const outcome of ["blocked", "redacted", "warned", "warned-sent", "allowed"]) {
			expect(parseFilters({ outcome }).outcome).toBe(outcome);
		}
		expect(parseFilters({ source: "extension" }).source).toBe("extension");
		expect(parseFilters({ source: "gateway" }).source).toBeUndefined();
	});

	it("filters by the extension as a source and by sending anyway as an outcome", async () => {
		await getGuardEventsReport("tenant-a", window, parseFilters({ source: "extension", outcome: "warned-sent" }));
		expect(queries()[0]).toContain("source = 'extension'");
		expect(queries()[0]).toContain("= 'warned-sent'");
	});

	it("counts sending anyway and allowed apart from warnings", async () => {
		read.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("AS warned_sent") && query.includes("AS people")
				? { data: [{ events: 5, blocked: 1, redacted: 0, warned: 1, warned_sent: 2, allowed: 1, people: 1, computers: 1, apps: 0 }], err: null }
				: { data: [], err: null }
		);
		const report = await getGuardEventsReport("tenant-a", window, {});
		expect(report.summary).toMatchObject({ events: 5, warned: 1, warnedSent: 2, allowed: 1 });
		const summarySql = queries().find((q) => q.includes("AS people")) || "";
		expect(summarySql).toContain("countIf(multiIf(");
		expect(summarySql).toContain("action = 'allow', 'allowed'");
	});

	it("shows the policy version and the reason given in each event", async () => {
		read.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("event_id = 'e9'") ? { data: [extensionRow()], err: null } : { data: [], err: null }
		);
		const detail = await getGuardEventDetail("tenant-a", "e9");
		expect(detail?.event).toMatchObject({ source: "extension", outcome: "warned-sent", policyVersion: "0123456789abcdef", overrideReason: "Customer asked for it" });
		expect(queries()[0]).toContain("policy_version, override_reason");
	});

	it("exports the source as Browser extension, with the policy version and reason", async () => {
		read.mockResolvedValue({ data: [extensionRow({ override_reason: "=cmd|calc" })], err: null });
		const csv = await buildGuardEventsCsv("tenant-a", window, {});
		const [header, line] = csv.split(/\r?\n/);
		expect(header).toContain("Policy version");
		expect(header).toContain("Reason for sending anyway");
		expect(line).toContain("Browser extension");
		expect(line).toContain("warned-sent");
		expect(line).toContain("0123456789abcdef");
		// A reason is typed by a person: a formula in it is defused.
		expect(line).toContain("'=cmd|calc");
	});
});

describe("guard event ingest — browser extension", () => {
	it("keeps the policy version and cuts the reason to 500 characters", async () => {
		await ingestCollectorEvents({
			events: [
				{
					name: COLLECTOR_EVENTS.guardDecision,
					time: "2026-09-18T10:00:00.000Z",
					attrs: {
						"shield360.guard.event_id": "ext-1",
						"shield360.guard.source": "extension",
						"shield360.guard.client": "claude-web",
						"shield360.guard.action": "warned-sent",
						"shield360.guard.target": "prompt",
						"shield360.guard.policy_version": "0123456789abcdef",
						"shield360.guard.override_reason": "r".repeat(2000),
					},
				},
			],
			tenantId: "tenant-a",
			collectorId: "col-1",
		});
		const call = insert.mock.calls.find(([params]) => params.table === COLLECTOR_TABLES.guardEvents);
		const row = call?.[0]?.values?.[0];
		expect(row).toMatchObject({ source: "extension", client: "claude-web", action: "warned-sent", target: "prompt", policy_version: "0123456789abcdef" });
		expect(row.override_reason).toHaveLength(500);
	});
});

// SHIELD: guard events from the AI proxy (`shield360 proxy serve`).
describe("AI proxy guard events", () => {
	const proxyRow = (over: Record<string, unknown> = {}) => ({
		event_id: "p1", occurred: "2026-09-29 10:00:00.000", outcome: "blocked", source: "proxy", client: "openai-api",
		target: "prompt", kinds: "ssn", tool: "", user_name: "svc-billing", host_name: "proxy-1", environment: "", session_id: "",
		model: "gpt-4o", guard_name: "prompt-protection", subject: "", findings: "[]", policy_version: "fedcba9876543210", override_reason: "",
		...over,
	});

	it("accepts the proxy as a source filter, and only known sources", () => {
		expect(parseFilters({ source: "proxy" }).source).toBe("proxy");
		expect(parseFilters({ source: "PROXY" }).source).toBeUndefined();
		expect(parseFilters({ source: "proxy' OR 1=1" }).source).toBeUndefined();
	});

	it("filters by the proxy as a source", async () => {
		await getGuardEventsReport("tenant-a", window, parseFilters({ source: "proxy" }));
		expect(queries()[0]).toContain("source = 'proxy'");
	});

	it("exports the source as AI proxy", async () => {
		read.mockResolvedValue({ data: [proxyRow()], err: null });
		const csv = await buildGuardEventsCsv("tenant-a", window, {});
		const [, line] = csv.split(/\r?\n/);
		expect(line).toContain("AI proxy");
		expect(line).toContain("fedcba9876543210");
	});
});

// SHIELD: security per app — the app filter.
describe("app filter", () => {
	it("keeps only a well-formed app name", () => {
		expect(parseFilters({ app: "checkout-api" }).app).toBe("checkout-api");
		expect(parseFilters({ app: "x' OR 1=1 --" }).app).toBeUndefined();
		expect(parseFilters({ app: 42 }).app).toBeUndefined();
	});

	it("matches the app column, or an older SDK report's client label", async () => {
		await getGuardEventsReport("tenant-a", window, parseFilters({ app: "checkout-api" }));
		for (const q of queries()) expect(q).toContain("if(app != '', app, if(source = 'sdk', client, '')) = 'checkout-api'");
	});

	it("returns each event's app", async () => {
		read.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("ORDER BY occurred_at DESC") ? { err: null, data: [{ event_id: "e1", app_name: "billing", kinds: "" }] } : { err: null, data: [] }
		);
		const report = await getGuardEventsReport("tenant-a", window, {});
		expect(report.events[0].app).toBe("billing");
	});
});
