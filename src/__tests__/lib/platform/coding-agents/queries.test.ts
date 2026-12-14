/**
 * Unit coverage for the coding-agents queries layer.
 *
 * Pure SQL builders (`buildSessionsHaving`) are tested for clause
 * shape; the exported ClickHouse helpers are exercised with a mocked
 * `dataCollector` so we cover entry points, pagination modes, cohort
 * floor behaviour, and dispute error paths without hitting a real DB.
 */

import { dataCollector } from "@/lib/platform/common";
import {
	DisputeError,
	getCodingSessionDigest,
	getCodingSessionUsage,
	codingSessionUsageSql,
	getCodingUserDigest,
	listCodingUsers,
	listSessions,
	submitClassificationDispute,
	writeAuditLog,
} from "@/lib/platform/coding-agents/queries";
import { buildSessionsHaving, escape, repoTail } from "@/lib/platform/coding-agents/query-builders";
import type { CodingAgentAuth } from "@/lib/platform/coding-agents/auth";

jest.mock("@/lib/platform/common", () => {
	const collector = jest.fn();
	return {
		dataCollector: collector,
		intelligenceDataCollector: collector,
	};
});

jest.mock("@/clickhouse/migrations/create-coding-agents-audit-migration", () => ({
	CODING_AGENT_AUDIT_LOG_TABLE: "coding_agent_audit_log",
	CODING_AGENT_DISPUTES_TABLE: "coding_agent_disputes",
}));

jest.mock("@/lib/platform/agent-loop/clickhouse", () => ({
	fetchLoopHitsByTraceIds: jest.fn(async () => new Map()),
	fetchLoopHitsByGroupIds: jest.fn(async () => new Map()),
}));

jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({
		table: "otel_traces",
		where: "1 = 1",
	})),
	scopeLegacyOtelTracesSql: jest.fn((query: string) => query),
	queryScopedTracesSql: jest.fn(async (query: string, _scope: unknown, dbConfigId?: string) => {
		const { intelligenceDataCollector } = jest.requireMock("@/lib/platform/common");
		return intelligenceDataCollector({ query }, "query", dbConfigId);
	}),
}));

const mockDataCollector = jest.mocked(dataCollector);

const auth: CodingAgentAuth = {
	userId: "user-1",
	organizationId: "org-1",
	role: "admin",
	rawRole: "admin",
};

const viewerAuth: CodingAgentAuth = {
	userId: "viewer-1",
	organizationId: "org-1",
	role: "viewer",
	rawRole: "member",
};

describe("buildSessionsHaving", () => {
	it("hides subagent rows by default", () => {
		const out = buildSessionsHaving({});
		expect(out).toContain("HAVING");
		expect(out).toContain("is_subagent = 0");
	});

	it("documents that parent chats with folded subagents stay visible", () => {
		// Regression lock: is_subagent = 0 must remain the default hide
		// predicate. The SQL that *computes* is_subagent (in queries.ts)
		// ignores Cursor self-parent_id echoes so a parent chat that
		// absorbed Task/subagent spans is NOT classified as is_subagent=1.
		// This HAVING clause is what the Sessions tab applies after that.
		const out = buildSessionsHaving({ vendor: "cursor" });
		expect(out).toMatch(/HAVING[\s\S]*is_subagent = 0/);
		expect(out).toContain("vendor = 'cursor'");
	});

	it("includes subagent rows when explicitly opted in", () => {
		const out = buildSessionsHaving({ includeSubagents: true });
		// When the operator opts in AND no other filters apply,
		// HAVING should be empty — anything else means a stray
		// implicit filter snuck in.
		expect(out).toBe("");
	});

	// SHIELD: the Costs page opens the sessions behind a repository,
	// project or model row.
	it("finds a repository however its remote is spelled: https, .git, ssh, trailing slash, case", () => {
		const out = buildSessionsHaving({ repo: "https://github.com/Shield360-AI/shield360-marketing.git" });
		// Both sides are normalised and meet on the org/repo tail.
		expect(out).toContain("endsWith(lower(replaceRegexpOne(replaceRegexpOne(replaceAll(SpanAttributes['vcs.repository.url.full'], ':', '/')");
		expect(out).toContain("'/shield360-ai/shield360-marketing')");
		expect(out).toContain("ResourceAttributes['vcs.repository.url.full']");
		expect(out).toContain("'\\\\.git$'");
		expect(out).toContain("'/+$'");
		expect(repoTail("git@github.com:Shield360-AI/shield360-marketing.git")).toBe("shield360-ai/shield360-marketing");
		expect(repoTail("https://github.com/Shield360-AI/shield360-marketing/")).toBe("shield360-ai/shield360-marketing");
		expect(repoTail("HTTPS://GitHub.com/Shield360-AI/Shield360-Marketing")).toBe("shield360-ai/shield360-marketing");
	});

	it("falls back to an exact match for a remote with no path", () => {
		const out = buildSessionsHaving({ repo: "shield-ai" });
		expect(out).toContain("SpanAttributes['vcs.repository.url.full'] = 'shield-ai'");
		expect(out).not.toContain("endsWith(");
	});

	it("finds a project by the last segment of the working folder or the repository", () => {
		const out = buildSessionsHaving({ project: "shield-ai" });
		expect(out).toContain("code.cwd");
		expect(out).toContain("vcs.repository.url.full");
		expect(out).toMatch(/splitByChar\('\/'.*= 'shield-ai'/);
		// A .git suffix and a trailing slash never stop the name matching.
		expect(out).toContain("'\\\\.git$'");
	});

	it("finds a model on any turn of the session, not only its latest", () => {
		const out = buildSessionsHaving({ model: "claude-fable-5-1" });
		expect(out).toContain("countIf(SpanAttributes['gen_ai.request.model'] = 'claude-fable-5-1') > 0");
	});

	it("escapes a quote inside a repository, project or model name", () => {
		const out = buildSessionsHaving({ repo: "x'y", project: "o'brien", model: "m'n" });
		expect(out).not.toMatch(/[^\\]'y/);
		expect(out).toContain("x\\'y");
		expect(out).toContain("o\\'brien");
		expect(out).toContain("m\\'n");
	});

	it("composes vendor + user + classification filters with AND", () => {
		const out = buildSessionsHaving({
			vendor: "cursor",
			user: "alice@example.com",
			classification: "work",
		});
		expect(out).toMatch(/HAVING /);
		expect(out).toContain("vendor = 'cursor'");
		expect(out).toContain("user = 'alice@example.com'");
		expect(out).toContain("classification = 'work'");
		expect(out).toContain("is_subagent = 0");
		// AND-joined; verify there's no stray OR or stray comma in
		// case a future refactor swaps the join.
		expect(out).not.toMatch(/\bOR\b/);
		expect(out).not.toContain(",");
	});

	it("escapes single quotes in user input to defang SQL injection", () => {
		// escape() is the same util used everywhere in queries.ts;
		// confirm it survives the buildSessionsHaving pass-through.
		// We use backslash-escaping (matching the existing helper),
		// so o'malley should render as o\'malley inside the literal.
		const out = buildSessionsHaving({ user: "o'malley" });
		expect(out).toContain("user = 'o\\'malley'");
		// Also confirm escape() directly: backslash-escape both
		// backslashes and apostrophes.
		expect(escape("a'b\\c")).toBe("a\\'b\\\\c");
	});

	it("preserves the is_subagent guard when only includeSubagents is set false explicitly", () => {
		const out = buildSessionsHaving({
			includeSubagents: false,
			vendor: "claude-code",
		});
		expect(out).toContain("vendor = 'claude-code'");
		expect(out).toContain("is_subagent = 0");
	});
});

describe("coding agent query service", () => {
	const originalOrgFilter = process.env.SHIELD360_REQUIRE_ORG_FILTER;

	beforeEach(() => {
		jest.clearAllMocks();
		delete process.env.SHIELD360_REQUIRE_ORG_FILTER;
		Object.defineProperty(global, "crypto", {
			value: { randomUUID: jest.fn(() => "dispute-1") },
			configurable: true,
		});
	});

	afterAll(() => {
		if (originalOrgFilter === undefined) {
			delete process.env.SHIELD360_REQUIRE_ORG_FILTER;
		} else {
			process.env.SHIELD360_REQUIRE_ORG_FILTER = originalOrgFilter;
		}
	});

	it("lists sessions with cursor pagination and total count", async () => {
		mockDataCollector
			.mockResolvedValueOnce({
				err: null,
				data: [
					{ session_id: "s1", started_at: "2026-01-02T00:00:00Z", user: "u1" },
					{ session_id: "s2", started_at: "2026-01-01T00:00:00Z", user: "u2" },
				],
			})
			.mockResolvedValueOnce({ err: null, data: [{ total: "12" }] });

		await expect(
			listSessions(auth, {
				limit: 1,
				withTotal: true,
				vendor: "cursor",
				user: "u1",
				classification: "work",
			})
		).resolves.toEqual({
			rows: [{ session_id: "s1", started_at: "2026-01-02T00:00:00Z", user: "u1" }],
			nextCursor: "2026-01-02T00:00:00Z",
			total: 12,
		});

		expect(mockDataCollector).toHaveBeenCalledTimes(2);
		expect(mockDataCollector.mock.calls[0][0]).toMatchObject({
			query: expect.stringContaining("LIMIT 2"),
		});
	});

	it("lists sessions with offset pagination, sort, and time bounds", async () => {
		process.env.SHIELD360_REQUIRE_ORG_FILTER = "1";
		const since = new Date("2026-01-01T00:00:00.000Z");
		const until = new Date("2026-01-31T00:00:00.000Z");
		mockDataCollector.mockResolvedValueOnce({
			err: null,
			data: [
				{ session_id: "s1", started_at: "2026-01-02T00:00:00Z", user: "u1" },
			],
		});

		const result = await listSessions(auth, {
			offset: 10,
			limit: 25,
			sortBy: "cost",
			sortDir: "asc",
			since,
			until,
			cursor: "ignored-when-offset",
		});

		expect(result).toEqual({
			rows: [{ session_id: "s1", started_at: "2026-01-02T00:00:00Z", user: "u1" }],
			nextCursor: null,
			total: null,
		});

		const query = mockDataCollector.mock.calls[0][0].query as string;
		expect(query).toContain("OFFSET 10");
		expect(query).toContain("ORDER BY cost_usd ASC");
		expect(query).toContain("2026-01-01T00:00:00.000Z");
		expect(query).toContain("2026-01-31T00:00:00.000Z");
		expect(query).toContain("shield360.organization.id");
		expect(query).toContain("org-1");
		expect(query).not.toContain("ignored-when-offset");
	});

	it("gives each session a trace id and span id taken from the same span", async () => {
		mockDataCollector.mockResolvedValueOnce({ err: null, data: [] });
		await listSessions(auth, { offset: 0, limit: 25 });
		const query = mockDataCollector.mock.calls[0][0].query as string;
		// The expression between the last `coalesce(` before `AS <alias>` and it.
		const column = (alias: string) => {
			const end = query.indexOf(`AS ${alias}`);
			const start = query.lastIndexOf("coalesce(", end);
			return query.slice(start, end).replace(/\s+/g, " ");
		};
		const traceId = column("trace_id");
		const spanId = column("session_root_span_id");
		// A chat spanning several traces used to get the latest trace with
		// the earliest span (argMax vs argMin), which the detail view could
		// not find: one ordering key now picks one row for both.
		expect(traceId).not.toMatch(/argMax\(|anyIf\(/);
		expect(spanId).not.toMatch(/argMax\(|anyIf\(/);
		expect(traceId.replace(/\b(argMinIf|argMin)\(TraceId,/g, "$1(X,")).toBe(
			spanId.replace(/\b(argMinIf|argMin)\(SpanId,/g, "$1(X,")
		);
		expect(traceId).toContain("argMinIf(TraceId, (Timestamp, SpanId)");
		expect(spanId).toContain("argMinIf(SpanId, (Timestamp, SpanId)");
	});

	it("lists sessions with a cursor clause and no next page", async () => {
		mockDataCollector.mockResolvedValueOnce({
			err: null,
			data: [{ session_id: "s1", started_at: "2026-01-01T00:00:00Z", user: "u1" }],
		});

		await expect(
			listSessions(auth, { cursor: "2026-01-05T00:00:00Z", limit: 50 })
		).resolves.toEqual({
			rows: [{ session_id: "s1", started_at: "2026-01-01T00:00:00Z", user: "u1" }],
			nextCursor: null,
			total: null,
		});

		expect(mockDataCollector.mock.calls[0][0].query).toContain(
			"WHERE started_at < '2026-01-05T00:00:00Z'"
		);
	});

	it("aggregates OpenCode snapshot counters numerically without losing total tokens", async () => {
		mockDataCollector.mockResolvedValue({ err: null, data: [] });

		await listSessions(auth, { limit: 10 });
		await getCodingSessionDigest(auth, "snapshot-session");
		await listCodingUsers(auth, { limit: 10 });

		const queries = mockDataCollector.mock.calls.map(
			([request]) => request.query as string
		);
		const perSpanTotal =
			/nullIf\(\s*toInt64OrZero\(SpanAttributes\['gen_ai\.usage\.total_tokens'\]\),\s*0\s*\)/;
		for (const query of queries) {
			expect(query).toMatch(perSpanTotal);
			expect(query).toContain("'coding_agent.session.snapshot'");
		}
		expect(queries[0]).toContain(
			"max(toInt64OrZero(SpanAttributes['coding_agent.session.tool_call_count']))"
		);
		expect(queries[2]).toContain(
			"max(toInt64OrZero(SpanAttributes['coding_agent.session.tool_call_count']))"
		);
		expect(queries[0]).toContain(
			"max(toInt64OrZero(SpanAttributes['coding_agent.session.duration_ms']))"
		);
		expect(queries[1]).toContain(
			"max(toInt64OrZero(SpanAttributes['coding_agent.session.duration_ms']))"
		);
		expect(queries.join("\n")).not.toMatch(
			/toInt64OrZero\((?:any|max)\(SpanAttributes\['coding_agent\.session\.(?:duration_ms|tool_call_count)'\]\)\)/
		);
	});

	it("falls back to default sort columns for unknown sortBy values", async () => {
		mockDataCollector.mockResolvedValueOnce({
			err: null,
			data: [{ session_id: "s1", started_at: "2026-01-01T00:00:00Z", user: "u1" }],
		});
		await listSessions(auth, {
			offset: 0,
			limit: 10,
			sortBy: "not-a-real-column" as any,
		});
		expect(mockDataCollector.mock.calls[0][0].query).toContain(
			"ORDER BY started_at DESC"
		);

		mockDataCollector.mockResolvedValueOnce({ err: null, data: [] });
		await listCodingUsers(auth, {
			sortBy: "not-a-real-column" as any,
		});
		expect(mockDataCollector.mock.calls[1][0].query).toMatch(
			/ORDER BY\s+user_last_ts\s+DESC/
		);
	});

	it("skips cohort lookup when all users are unknown/low_cohort", async () => {
		mockDataCollector.mockResolvedValueOnce({
			err: null,
			data: [
				{ session_id: "s1", started_at: "2026-01-02T00:00:00Z", user: "unknown" },
				{ session_id: "s2", started_at: "2026-01-01T00:00:00Z", user: "low_cohort" },
			],
		});

		const result = await listSessions(viewerAuth, { limit: 10 });
		expect(result.rows).toHaveLength(2);
		expect(mockDataCollector).toHaveBeenCalledTimes(1);
	});

	it("applies the cohort floor for non-admin session lists", async () => {
		mockDataCollector
			.mockResolvedValueOnce({
				err: null,
				data: [
					{ session_id: "s1", started_at: "2026-01-02T00:00:00Z", user: "alice" },
					{ session_id: "s2", started_at: "2026-01-01T00:00:00Z", user: "unknown" },
				],
			})
			.mockResolvedValueOnce({
				err: null,
				data: [{ user: "alice", sessions: 2 }],
			});

		const result = await listSessions(viewerAuth, { limit: 10 });
		expect(result.rows).toEqual([
			{ session_id: "s1", started_at: "2026-01-02T00:00:00Z", user: "low_cohort" },
			{ session_id: "s2", started_at: "2026-01-01T00:00:00Z", user: "unknown" },
		]);
		expect(mockDataCollector.mock.calls[1][0].query).toContain("alice");
	});

	it("throws when listSessions dataCollector fails", async () => {
		mockDataCollector.mockResolvedValueOnce({
			err: new Error("clickhouse down"),
			data: [],
		});

		await expect(listSessions(auth)).rejects.toThrow("clickhouse down");
	});

	it("lists users and normalizes numeric fields", async () => {
		mockDataCollector
			.mockResolvedValueOnce({ err: null, data: [{ total: "1" }] })
			.mockResolvedValueOnce({
				err: null,
				data: [
					{
						user: "alice@example.com",
						last_seen: "2026-01-01T00:00:00Z",
						session_count: "3",
						tool_call_count: "7",
						cost_usd: "1.25",
						total_tokens: "1000",
						top_vendor: "cursor",
						classification_work: "2",
						classification_personal: "1",
						lines_added: "10",
						lines_accepted: "8",
						lines_rejected: "2",
						acceptance_pct: "80",
						commit_count: "1",
						pr_count: "1",
					},
				],
			});

		await expect(
			listCodingUsers(auth, {
				withTotal: true,
				vendor: "cursor",
				sortBy: "tokens",
				sortDir: "asc",
			})
		).resolves.toEqual({
			rows: [
				expect.objectContaining({
					user: "alice@example.com",
					session_count: 3,
					tool_call_count: 7,
					cost_usd: 1.25,
					total_tokens: 1000,
					classification_work: 2,
					classification_personal: 1,
					lines_added: 10,
					lines_accepted: 8,
					lines_rejected: 2,
					acceptance_pct: 80,
					commit_count: 1,
					pr_count: 1,
				}),
			],
			total: 1,
		});
	});

	it("lists users for viewers without a total query", async () => {
		mockDataCollector.mockResolvedValueOnce({
			err: null,
			data: [{ user: "low_cohort", session_count: "1", acceptance_pct: "0" }],
		});

		const result = await listCodingUsers(viewerAuth, { limit: 10 });
		expect(result.total).toBeNull();
		expect(result.rows[0]).toMatchObject({ user: "low_cohort", session_count: 1 });
		expect(mockDataCollector).toHaveBeenCalledTimes(1);
		expect(mockDataCollector.mock.calls[0][0].query).toContain("low_cohort");
	});

	it("throws when listCodingUsers dataCollector fails", async () => {
		mockDataCollector.mockResolvedValueOnce({
			err: new Error("users query failed"),
			data: [],
		});

		await expect(listCodingUsers(auth)).rejects.toThrow("users query failed");
	});

	it("returns null for empty or missing session digests", async () => {
		await expect(getCodingSessionDigest(auth, "")).resolves.toBeNull();

		mockDataCollector.mockResolvedValueOnce({ err: null, data: [] });
		await expect(getCodingSessionDigest(auth, "s1")).resolves.toBeNull();
	});

	it("normalizes session digest rows", async () => {
		mockDataCollector.mockResolvedValueOnce({
			err: null,
			data: [
				{
					session_id: "s1",
					lines_added: "12",
					lines_removed: "2",
					lines_accepted: "8",
					lines_rejected: "2",
					edit_accept_count: "4",
					edit_reject_count: "1",
					commit_count: "2",
					pr_count: "1",
					total_tokens: "100",
					input_tokens: "40",
					output_tokens: "60",
					cost_usd: "0.5",
					duration_ms: "3000",
					model: "gpt-4.1",
					repo_url: "https://github.com/Shield360-AI/Shield360",
					branch: "main",
					working_dir: "/repo/shield360",
					working_dir_label: "repo/shield360",
				},
			],
		});

		await expect(getCodingSessionDigest(auth, "s1")).resolves.toEqual({
			session_id: "s1",
			lines_added: 12,
			lines_removed: 2,
			lines_accepted: 8,
			lines_rejected: 2,
			edit_accept_count: 4,
			edit_reject_count: 1,
			commit_count: 2,
			pr_count: 1,
			acceptance_pct: 80,
			total_tokens: 100,
			input_tokens: 40,
			output_tokens: 60,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
			cost_usd: 0.5,
			duration_ms: 3000,
			model: "gpt-4.1",
			tool: "",
			os_user: "",
			billing_mode: "",
			billing_plan: "",
			billing_overage: false,
			repo_url: "https://github.com/Shield360-AI/Shield360",
			branch: "main",
			working_dir: "/repo/shield360",
			working_dir_label: "repo/shield360",
		});
	});

	it("returns acceptance_pct 0 when there are no edit decisions", async () => {
		mockDataCollector.mockResolvedValueOnce({
			err: null,
			data: [
				{
					session_id: "s1",
					edit_accept_count: 0,
					edit_reject_count: 0,
					lines_added: 0,
					lines_removed: 0,
					lines_accepted: 0,
					lines_rejected: 0,
					commit_count: 0,
					pr_count: 0,
					total_tokens: 0,
					input_tokens: 0,
					output_tokens: 0,
					cost_usd: 0,
					duration_ms: 0,
					model: "",
				},
			],
		});

		await expect(getCodingSessionDigest(auth, "s1")).resolves.toMatchObject({
			acceptance_pct: 0,
			edit_accept_count: 0,
			edit_reject_count: 0,
		});
	});

	it("hides session digests below the cohort floor for viewers", async () => {
		mockDataCollector
			.mockResolvedValueOnce({
				err: null,
				data: [
					{
						session_id: "s1",
						user: "alice",
						edit_accept_count: 0,
						edit_reject_count: 0,
					},
				],
			})
			.mockResolvedValueOnce({ err: null, data: [{ sessions: 2 }] });

		await expect(getCodingSessionDigest(viewerAuth, "s1")).resolves.toBeNull();
	});

	it("returns session digests for viewers above the cohort floor", async () => {
		mockDataCollector
			.mockResolvedValueOnce({
				err: null,
				data: [
					{
						session_id: "s1",
						user: "alice",
						edit_accept_count: "1",
						edit_reject_count: "1",
						lines_added: 0,
					},
				],
			})
			.mockResolvedValueOnce({ err: null, data: [{ sessions: 5 }] });

		await expect(getCodingSessionDigest(viewerAuth, "s1")).resolves.toMatchObject({
			session_id: "s1",
			acceptance_pct: 50,
		});
	});

	it("fails closed when session cohort lookup errors", async () => {
		const errorSpy = jest.spyOn(console, "error").mockImplementation();
		mockDataCollector
			.mockResolvedValueOnce({
				err: null,
				data: [{ session_id: "s1", user: "alice", edit_accept_count: 1 }],
			})
			.mockResolvedValueOnce({ err: new Error("cohort failed"), data: [] });

		await expect(getCodingSessionDigest(viewerAuth, "s1")).resolves.toBeNull();
		expect(errorSpy).toHaveBeenCalledWith(
			"coding_agent.session.cohort_lookup_failed",
			expect.any(Error)
		);
		errorSpy.mockRestore();
	});

	it("throws when getCodingSessionDigest dataCollector fails", async () => {
		mockDataCollector.mockResolvedValueOnce({
			err: new Error("digest failed"),
			data: [],
		});

		await expect(getCodingSessionDigest(auth, "s1")).rejects.toThrow(
			"digest failed"
		);
	});

	it("returns null for empty user digests", async () => {
		await expect(getCodingUserDigest(auth, "")).resolves.toBeNull();

		mockDataCollector
			.mockResolvedValueOnce({ err: null, data: [] })
			.mockResolvedValueOnce({ err: null, data: [] });
		await expect(getCodingUserDigest(auth, "alice")).resolves.toBeNull();
	});

	it("normalizes user digests and top vendors", async () => {
		mockDataCollector
			.mockResolvedValueOnce({
				err: null,
				data: [
					{
						user: "alice",
						first_seen: "2026-01-01T00:00:00Z",
						last_seen: "2026-01-02T00:00:00Z",
						session_count: "6",
						tool_call_count: "12",
						cost_usd: "1.5",
						classification_work: "4",
						classification_personal: "1",
						classification_disputed: "0",
						classification_unknown: "1",
						lines_added: "20",
						lines_removed: "5",
						lines_accepted: "15",
						lines_rejected: "5",
						edit_accept_count: "3",
						edit_reject_count: "1",
						commit_count: "2",
						pr_count: "1",
						acceptance_pct: "75",
					},
				],
			})
			.mockResolvedValueOnce({
				err: null,
				data: [{ vendor: "cursor", sessions: "4" }],
			});

		await expect(getCodingUserDigest(auth, "alice")).resolves.toEqual({
			user: "alice",
			first_seen: "2026-01-01T00:00:00Z",
			last_seen: "2026-01-02T00:00:00Z",
			session_count: 6,
			tool_call_count: 12,
			cost_usd: 1.5,
			classification_work: 4,
			classification_personal: 1,
			classification_disputed: 0,
			classification_unknown: 1,
			lines_added: 20,
			lines_removed: 5,
			lines_accepted: 15,
			lines_rejected: 5,
			edit_accept_count: 3,
			edit_reject_count: 1,
			commit_count: 2,
			pr_count: 1,
			acceptance_pct: 75,
			top_vendors: [{ vendor: "cursor", sessions: 4 }],
		});

		expect(mockDataCollector.mock.calls[0][0].query).toContain("alice");
		expect(mockDataCollector.mock.calls[1][0].query).toContain("GROUP BY vendor");
	});

	it("hides user digests below the cohort floor for viewers", async () => {
		mockDataCollector
			.mockResolvedValueOnce({
				err: null,
				data: [{ user: "alice", session_count: "2", acceptance_pct: 0 }],
			})
			.mockResolvedValueOnce({ err: null, data: [] });

		await expect(getCodingUserDigest(viewerAuth, "alice")).resolves.toBeNull();
	});

	it("throws when getCodingUserDigest dataCollector fails", async () => {
		mockDataCollector
			.mockResolvedValueOnce({ err: new Error("user digest failed"), data: [] })
			.mockResolvedValueOnce({ err: null, data: [] });

		await expect(getCodingUserDigest(auth, "alice")).rejects.toThrow(
			"user digest failed"
		);
	});

	it("submits classification disputes and audit logs", async () => {
		mockDataCollector
			.mockResolvedValueOnce({ err: null, data: [{ hit: 1 }] })
			.mockResolvedValueOnce({ err: null, data: [] })
			.mockResolvedValueOnce({ err: null, data: [{ n: 0 }] })
			.mockResolvedValueOnce({ err: null, data: [] })
			.mockResolvedValueOnce({ err: null, data: [] });

		await expect(
			submitClassificationDispute(auth, {
				sessionId: "s1",
				currentClassification: "work",
				requestedClassification: "personal",
				rationale: "Personal experiment.",
			})
		).resolves.toEqual({ id: "dispute-1" });

		expect(mockDataCollector).toHaveBeenLastCalledWith(
			expect.objectContaining({
				values: [
					expect.objectContaining({
						action: "coding_agent.classification.dispute",
						subject: "s1",
					}),
				],
			}),
			"insert",
			undefined
		);
	});

	it.each([
		[[{ err: null, data: [] }], "not_found", 404],
		[
			[
				{ err: null, data: [{ hit: 1 }] },
				{ err: null, data: [{ hit: 1 }] },
			],
			"duplicate",
			409,
		],
		[
			[
				{ err: null, data: [{ hit: 1 }] },
				{ err: null, data: [] },
				{ err: null, data: [{ n: 20 }] },
			],
			"rate_limited",
			429,
		],
		// Fail-closed lookup errors map to the same user-facing codes.
		[[{ err: new Error("lookup failed"), data: [] }], "not_found", 404],
		[
			[
				{ err: null, data: [{ hit: 1 }] },
				{ err: new Error("dedupe failed"), data: [] },
			],
			"duplicate",
			409,
		],
		[
			[
				{ err: null, data: [{ hit: 1 }] },
				{ err: null, data: [] },
				{ err: new Error("rate failed"), data: [] },
			],
			"rate_limited",
			429,
		],
	])(
		"throws %s dispute errors",
		async (responses, code, status) => {
			const errorSpy = jest.spyOn(console, "error").mockImplementation();
			for (const response of responses) {
				mockDataCollector.mockResolvedValueOnce(response as any);
			}

			await expect(
				submitClassificationDispute(auth, {
					sessionId: "s1",
					currentClassification: "work",
					requestedClassification: "personal",
					rationale: "Personal experiment.",
				})
			).rejects.toMatchObject({ code, status });
			errorSpy.mockRestore();
		}
	);

	it("throws when dispute insert fails", async () => {
		mockDataCollector
			.mockResolvedValueOnce({ err: null, data: [{ hit: 1 }] })
			.mockResolvedValueOnce({ err: null, data: [] })
			.mockResolvedValueOnce({ err: null, data: [{ n: 0 }] })
			.mockResolvedValueOnce({ err: new Error("insert failed"), data: [] });

		await expect(
			submitClassificationDispute(auth, {
				sessionId: "s1",
				currentClassification: "work",
				requestedClassification: "personal",
				rationale: "Personal experiment.",
			})
		).rejects.toThrow("insert failed");
	});

	it("swallows audit log insert failures", async () => {
		const errorSpy = jest.spyOn(console, "error").mockImplementation();
		mockDataCollector.mockResolvedValueOnce({
			err: new Error("insert failed"),
			data: [],
		});

		await expect(
			writeAuditLog(auth, {
				action: "coding_agent.test",
				subject: "s1",
			})
		).resolves.toBeUndefined();

		expect(errorSpy).toHaveBeenCalledWith(
			"coding_agent.audit_log.insert_failed",
			expect.any(Error)
		);
		errorSpy.mockRestore();
	});
});

describe("DisputeError", () => {
	it("carries status and machine-readable codes", () => {
		const error = new DisputeError("duplicate", 409, "Duplicate");

		expect(error).toBeInstanceOf(Error);
		expect(error.code).toBe("duplicate");
		expect(error.status).toBe(409);
		expect(error.message).toBe("Duplicate");
	});
});

describe("getCodingSessionUsage (drill-down F2)", () => {
	beforeEach(() => mockDataCollector.mockReset());

	it("reads one session's model calls, newest first, never a prompt or an answer", () => {
		const sql = codingSessionUsageSql(auth, escape("sess-1' OR 1=1"));
		expect(sql).toContain("ORDER BY Timestamp DESC");
		expect(sql).not.toMatch(/prompt|completion\.content|tool\.arguments/i);
		expect(sql).toContain("\\'");
	});

	it("is withheld wherever the digest is", async () => {
		mockDataCollector.mockResolvedValue({ data: [], err: null } as never);
		expect(await getCodingSessionUsage(auth, "missing")).toBeNull();
	});

	it("returns the lines, capped, once the digest answers", async () => {
		mockDataCollector
			.mockResolvedValueOnce({ data: [{ session_id: "s1", user: "u" }], err: null } as never)
			.mockResolvedValueOnce({ data: [{ at: "2026-11-19 10:00:00", span_id: "a1", operation: "llm", model: "m", input_tokens: "10", output_tokens: 5, cache_read_tokens: 0, cost_usd: 0.01 }], err: null } as never);
		const out = await getCodingSessionUsage(auth, "s1");
		expect(out?.lines).toEqual([{ at: "2026-11-19 10:00:00", spanId: "a1", operation: "llm", model: "m", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, costUsd: 0.01 }]);
		expect(out?.truncated).toBe(false);
	});
});
