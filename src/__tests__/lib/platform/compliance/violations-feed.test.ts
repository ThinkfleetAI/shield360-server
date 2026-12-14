/**
 * @jest-environment node
 *
 * SHIELD: unified violations — the feed's merge, sort, paging and filters,
 * with each source's reader mocked, and that a caller's categories decide
 * which tables are read at all.
 */

jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [], err: null })) }));
jest.mock("@/lib/platform/collector/queries", () => ({
	...jest.requireActual("@/lib/platform/collector/queries"),
	readCollector: jest.fn(async () => []),
}));

import { readCollector } from "@/lib/platform/collector/queries";
import {
	allowedFeedCategories,
	decodeCursor,
	encodeCursor,
	FEED_CATEGORIES,
	getViolationFeed,
	getViolationFeedPage,
	guardKindSeverity,
	mergePages,
	parseFeedInput,
	type FeedCategory,
	type FeedRow,
} from "@/lib/platform/compliance/violations-feed";

const read = readCollector as unknown as jest.Mock;
const TENANT = "cfg_a";
const WINDOW = { start: new Date("2026-09-23T00:00:00Z"), end: new Date("2026-09-30T00:00:00Z") };
const ALL: FeedCategory[] = [...FEED_CATEGORIES];
const input = (filters = {}, extra: { cursor?: { t: string; id: string } | null; limit?: number } = {}) => ({
	filters,
	cursor: extra.cursor ?? null,
	limit: extra.limit ?? 50,
});

const guardRow = (id: string, occurred: string, extra: Record<string, string> = {}) => ({
	event_id: id,
	occurred,
	u_category: "sensitive_data",
	u_outcome: "blocked",
	u_channel: "browser_extension",
	u_severity: "critical",
	client: "chatgpt-web",
	target: "prompt",
	kinds: "ssn",
	user_name: "ana@acme.com",
	host_name: "",
	subject: "",
	findings: JSON.stringify([{ kind: "ssn", masked: "***-**-1234", fingerprint: "0123456789abcdef" }]),
	policy_version: "v7",
	override_reason: "",
	...extra,
});
const sequenceRow = (id: string, occurred: string) => ({
	event_id: id,
	occurred,
	u_category: "sequence",
	u_outcome: "not_enforceable",
	u_channel: "coding_agent",
	u_severity: "critical",
	client: "cursor",
	policy_id: "secret-then-egress",
	policy_name: "Secret then egress",
	message: "Read a secret then called the network",
	trigger_tool: "Bash",
	agent_name: "",
	user_name: "bo@acme.com",
	host_name: "bo-mac",
});
const injectionRow = (id: string, occurred: string) => ({
	event_id: id,
	occurred,
	u_category: "prompt_injection",
	u_outcome: "blocked",
	u_channel: "gateway_agent",
	u_severity: "critical",
	client: "mcp-gateway",
	source: "tool_result",
	score: "0.91",
	rules: "override.ignore_previous",
	categories: "instruction_override",
	tool: "fetch",
	hook_event: "",
	agent_name: "support-bot",
	user_name: "",
	host_name: "",
	session_id: "s1",
	subject: "",
	llm_checked: 0,
	findings: JSON.stringify([{ rule: "override.ignore_previous", category: "instruction_override", snippet: "ignore all prev…" }]),
});

/** Answers each query by the table its page reads; aggregates get what `aggregates` says. */
function serve(pages: { guard?: unknown[]; sequence?: unknown[]; injection?: unknown[] }, aggregates: Record<string, unknown[]> = {}) {
	read.mockImplementation(async (sql: string) => {
		if (sql.includes("UNION ALL") || sql.startsWith("SELECT c,") || sql.startsWith("SELECT uniqExact") || sql.startsWith("SELECT b AS bucket")) {
			if (sql.startsWith("SELECT c,")) return aggregates.byCategory || [];
			if (sql.startsWith("SELECT uniqExact")) return aggregates.people || [];
			return aggregates.trend || [];
		}
		if (sql.startsWith("SELECT policy_id")) return aggregates.byPolicy || [];
		if (sql.includes("FROM shield360_guard_events")) return pages.guard || [];
		if (sql.includes("FROM shield360_policy_violations")) return pages.sequence || [];
		if (sql.includes("FROM shield360_injection_events")) return pages.injection || [];
		return [];
	});
}

const tablesRead = () => read.mock.calls.map(([sql]) => String(sql)).join("\n");

beforeEach(() => {
	read.mockReset();
	read.mockResolvedValue([]);
});

describe("input", () => {
	it("keeps well-formed filters and refuses unknown values", () => {
		const [err, ok] = parseFeedInput({ category: "sensitive_data", outcome: "sent_anyway", channel: "ai_proxy", severity: "critical", person: " ana@acme.com ", kind: "credit-card", policyId: "secret-then-egress", limit: 25 });
		expect(err).toBeNull();
		expect(ok).toEqual({
			filters: { category: "sensitive_data", outcome: "sent_anyway", channel: "ai_proxy", severity: "critical", person: "ana@acme.com", kind: "credit-card", policyId: "secret-then-egress" },
			cursor: null,
			limit: 25,
		});
		for (const bad of [{ category: "everything" }, { outcome: "redacted" }, { channel: "email" }, { severity: "high" }, { kind: "a b" }, { policyId: "x' OR 1=1" }, { person: 7 }, { limit: 0 }, { limit: 500 }, { cursor: "nope" }]) {
			const [e, v] = parseFeedInput(bad);
			expect(e).toBeTruthy();
			expect(v).toBeNull();
		}
		// Empty values are "no filter", not errors.
		expect(parseFeedInput({ category: "", outcome: null })[1]?.filters).toEqual({});
	});

	it("round-trips a cursor and refuses a tampered one", () => {
		const c = { t: "2026-09-29 10:00:00.123", id: "abc" };
		expect(decodeCursor(encodeCursor(c))).toEqual(c);
		expect(decodeCursor(Buffer.from(JSON.stringify({ t: "now()", id: "x" })).toString("base64url"))).toBeNull();
		expect(decodeCursor(Buffer.from(JSON.stringify({ t: c.t, id: "a\u0000b" })).toString("base64url"))).toBeNull();
	});

	it("maps guard kinds to the inspection defaults", () => {
		expect(guardKindSeverity("ssn")).toBe("critical");
		expect(guardKindSeverity("aws-access-key")).toBe("critical");
		expect(guardKindSeverity("email")).toBe("warning");
		expect(guardKindSeverity("uninspected")).toBe("info");
	});
});

describe("permissions", () => {
	it("gives each category only with its own page's permission", () => {
		expect(allowedFeedCategories(["policies.read"])).toEqual(["sequence"]);
		expect(allowedFeedCategories(["policies.read", "compliance.dataprotection.view"])).toEqual(["sensitive_data", "ai_tool", "unapproved_model", "sequence", "canary", "collector_rule"]);
		expect(allowedFeedCategories(["policies.read", "compliance.injection.view"])).toEqual(["sequence", "prompt_injection"]);
		expect(allowedFeedCategories(["compliance.*", "policies.*"])).toEqual(ALL);
		expect(allowedFeedCategories([])).toEqual([]);
	});

	it("never reads guard or injection tables for a caller who may see only sequence violations", async () => {
		serve({ sequence: [sequenceRow("a".repeat(32), "2026-09-29 10:00:00.000")] });
		const report = await getViolationFeed(TENANT, WINDOW, input(), ["sequence"]);
		expect(report.rows.map((r) => r.category)).toEqual(["sequence"]);
		expect(report.hidden).toEqual(["sensitive_data", "ai_tool", "unapproved_model", "prompt_injection", "canary", "collector_rule"]);
		expect(tablesRead()).not.toMatch(/shield360_guard_events|shield360_injection_events/);
	});

	it("asking for a hidden category reads nothing", async () => {
		const page = await getViolationFeedPage(TENANT, WINDOW, input({ category: "sensitive_data" }), ["sequence"]);
		expect(page.rows).toEqual([]);
		expect(read).not.toHaveBeenCalled();
	});
});

describe("merge and paging", () => {
	it("merges every source newest first and pages with a cursor", async () => {
		serve({
			guard: [guardRow("g2", "2026-09-29 12:00:00.000"), guardRow("g1", "2026-09-27 12:00:00.000")],
			sequence: [sequenceRow("s1", "2026-09-28 12:00:00.000")],
			injection: [injectionRow("i1", "2026-09-29 12:00:00.000"), injectionRow("i0", "2026-09-26 12:00:00.000")],
		});
		const page = await getViolationFeedPage(TENANT, WINDOW, input({}, { limit: 3 }), ALL);
		// Same instant: the larger event id first, as ORDER BY occurred_at DESC, event_id DESC.
		expect(page.rows.map((r) => r.eventId)).toEqual(["i1", "g2", "s1"]);
		expect(page.rows.map((r) => r.category)).toEqual(["prompt_injection", "sensitive_data", "sequence"]);
		expect(page.nextCursor).toBeTruthy();
		expect(decodeCursor(page.nextCursor as string)).toEqual({ t: "2026-09-28 12:00:00.000", id: "s1" });
		// Every source asked for one more than the page, in its sort order, with the tenant.
		for (const [sql, tenant] of read.mock.calls) {
			expect(tenant).toBe(TENANT);
			expect(sql).toContain("database_config_id = 'cfg_a'");
			expect(sql).toContain("ORDER BY occurred_at DESC, event_id DESC LIMIT 4");
		}

		read.mockClear();
		serve({ guard: [guardRow("g1", "2026-09-27 12:00:00.000")], injection: [injectionRow("i0", "2026-09-26 12:00:00.000")] });
		const next = await getViolationFeedPage(TENANT, WINDOW, input({}, { cursor: decodeCursor(page.nextCursor as string), limit: 3 }), ALL);
		expect(next.rows.map((r) => r.eventId)).toEqual(["g1", "i0"]);
		expect(next.nextCursor).toBeNull();
		for (const [sql] of read.mock.calls) expect(sql).toContain("(occurred_at, event_id) < (toDateTime64('2026-09-28 12:00:00.000', 3), 's1')");
	});

	it("sorts across sources without a cursor when there is no more", () => {
		const row = (eventId: string, occurredAt: string) => ({ eventId, occurredAt }) as FeedRow;
		const merged = mergePages([[row("b", "2026-09-01 00:00:00.000")], [row("a", "2026-09-02 00:00:00.000")]], 5);
		expect(merged.rows.map((r) => r.eventId)).toEqual(["a", "b"]);
		expect(merged.nextCursor).toBeNull();
	});

	it("normalizes each source's row, keeping only masked values", async () => {
		serve({
			guard: [guardRow("g1", "2026-09-29 12:00:00.000", { u_outcome: "sent_anyway", override_reason: "Customer asked for it" })],
			sequence: [sequenceRow("s1", "2026-09-28 12:00:00.000")],
			injection: [injectionRow("i1", "2026-09-27 12:00:00.000")],
		});
		const { rows } = await getViolationFeedPage(TENANT, WINDOW, input(), ALL);
		const [g, s, i] = rows;
		expect(g).toMatchObject({ id: "guard:g1", outcome: "sent_anyway", channel: "browser_extension", kinds: ["ssn"], summary: "[ssn:fp_01234567]", reason: "Customer asked for it", policyVersion: "v7", detailRef: { kind: "guard_event", id: "g1" } });
		expect(s).toMatchObject({ outcome: "not_enforceable", policyName: "Secret then egress", policyId: "secret-then-egress", detailRef: { kind: "sequence_violation", id: "s1" } });
		expect(i).toMatchObject({ outcome: "blocked", channel: "gateway_agent", agent: "support-bot", kinds: ["instruction_override"], detailRef: { kind: "injection_event", id: "i1" } });
		expect(i.injection).toMatchObject({ score: 0.91, rules: ["override.ignore_previous"], findings: [{ snippet: "ignore all prev…" }] });
	});
});

describe("filters", () => {
	it("pushes each filter into the sources that can match it and skips the rest", async () => {
		await getViolationFeedPage(TENANT, WINDOW, input({ outcome: "masked" }), ALL);
		expect(tablesRead()).toContain("shield360_guard_events");
		expect(tablesRead()).not.toMatch(/shield360_policy_violations|shield360_injection_events/);

		read.mockClear();
		await getViolationFeedPage(TENANT, WINDOW, input({ outcome: "not_enforceable" }), ALL);
		expect(tablesRead()).not.toContain("shield360_guard_events");
		expect(tablesRead()).toMatch(/multiIf\(action = 'block', 'blocked', mode = 'block', 'not_enforceable', 'warned'\) = 'not_enforceable'/);

		read.mockClear();
		await getViolationFeedPage(TENANT, WINDOW, input({ policyId: "secret-then-egress" }), ALL);
		expect(read).toHaveBeenCalledTimes(1);
		expect(tablesRead()).toContain("policy_id = 'secret-then-egress'");

		read.mockClear();
		await getViolationFeedPage(TENANT, WINDOW, input({ kind: "ssn" }), ALL);
		expect(tablesRead()).not.toContain("shield360_policy_violations");
		expect(tablesRead()).toContain("has(splitByChar(',', kinds), 'ssn')");

		read.mockClear();
		await getViolationFeedPage(TENANT, WINDOW, input({ channel: "browser_extension" }), ALL);
		expect(read).toHaveBeenCalledTimes(1);

		read.mockClear();
		await getViolationFeedPage(TENANT, WINDOW, input({ category: "ai_tool", person: "o'brien", severity: "warning" }), ALL);
		const sql = tablesRead();
		expect(read).toHaveBeenCalledTimes(1);
		expect(sql).toContain("IN ('ai_tool')");
		expect(sql).toContain("user_name = 'o\\'brien'");
		expect(sql).toMatch(/\(guard_name = 'approved-models'\), 'warning', \(guard_name IN \('ai-tools', 'ai-accounts'\) OR target = 'site'\), 'warning'.*\) = 'warning'/);
		expect(sql).toContain("occurred_at >= parseDateTimeBestEffort('2026-09-23 00:00:00')");
	});
});

describe("summary", () => {
	it("adds the categories up, leaves allowed out of Violations and counts people once", async () => {
		serve(
			{},
			{
				byCategory: [
					{ c: "sensitive_data", total: 10, blocked: 4, masked: 3, warned: 1, sent_anyway: 1, not_enforceable: 0, allowed: 1 },
					{ c: "sequence", total: 5, blocked: 1, masked: 0, warned: 2, sent_anyway: 0, not_enforceable: 2, allowed: 0 },
				],
				people: [{ people: 6 }],
				trend: [{ bucket: "2026/09/29", total: 3, blocked: 1, masked: 1, warned: 1, sent_anyway: 0, not_enforceable: 0, allowed: 0 }],
				byPolicy: [{ policy_id: "secret-then-egress", policy_name: "Secret then egress", violations: 5 }],
			}
		);
		const report = await getViolationFeed(TENANT, WINDOW, input(), ALL);
		expect(report.summary).toEqual({ total: 15, blocked: 5, masked: 3, warned: 3, sentAnyway: 1, notEnforceable: 2, allowed: 1, violations: 14, people: 6 });
		expect(report.byCategory.map((c) => c.category)).toEqual(["sensitive_data", "sequence"]);
		expect(report.byPolicy).toEqual([{ policyId: "secret-then-egress", policyName: "Secret then egress", violations: 5 }]);
		expect(report.trend).toEqual([{ bucket: "2026/09/29", blocked: 1, masked: 1, warned: 1, sentAnyway: 0, notEnforceable: 0 }]);
		const union = read.mock.calls.map(([q]) => String(q)).find((q) => q.startsWith("SELECT c,")) as string;
		expect(union.match(/database_config_id = 'cfg_a'/g)).toHaveLength(3);
	});
});
