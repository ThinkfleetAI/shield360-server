/**
 * @jest-environment node
 */
const mockQuery = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/clickhouse/clickhouse-client", () => ({
	__esModule: true,
	default: (config: { id: string }) => ({
		acquire: async () => ({ query: (args: { query: string }) => mockQuery(config.id, args.query) }),
		release: jest.fn(),
	}),
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/platform/agents/logger", () => ({ agentsLogger: { error: jest.fn() } }));
// The coding-agents session SQL module imports its audit tables from a migration that reaches the auth stack.
jest.mock("@/clickhouse/migrations/create-coding-agents-audit-migration", () => ({
	CODING_AGENT_AUDIT_LOG_TABLE: "coding_agent_audit_log",
	CODING_AGENT_DISPUTES_TABLE: "coding_agent_disputes",
}));

import {
	buildNodeCollectorQueries,
	buildNodeSessionsQuery,
	buildNodeSpanQueries,
	getLiveNodeDetail,
	nodeSpanPredicate,
	parseLiveNodeRef,
} from "@/lib/platform/traffic/node-detail";
import type { TrafficSource } from "@/lib/platform/traffic/organisation";

const qs = (q: string) => new URLSearchParams(q);
function source(id: string, projectName: string, isCurrentProject = false): TrafficSource {
	return { id, projectId: `p-${id}`, projectName, environment: "production", isCurrentProject, config: { id } as never };
}

beforeEach(() => mockQuery.mockReset());

describe("parseLiveNodeRef", () => {
	it("reads an agent, a computer and a target", () => {
		expect(parseLiveNodeRef(qs("type=agent&source=db-a&env=production&service=support-bot"))).toEqual({
			ok: true,
			value: { type: "agent", sourceId: "db-a", environment: "production", service: "support-bot" },
		});
		expect(parseLiveNodeRef(qs("type=computer&source=db-a&collector=c-1&host=ryans-mbp"))).toMatchObject({ ok: true });
		expect(parseLiveNodeRef(qs("type=computer&source=db-a&host=ryans-mbp"))).toMatchObject({ ok: true });
		expect(parseLiveNodeRef(qs("type=target&kind=tool&target=Bash"))).toMatchObject({ ok: true });
	});

	it.each([
		["no type", ""],
		["an unknown type", "type=person"],
		["a malformed database id", "type=agent&source=db%27--&service=x"],
		["an agent without a service", "type=agent&source=db-a"],
		["a computer with neither id nor host", "type=computer&source=db-a"],
		["a malformed collector id", "type=computer&source=db-a&collector=a%20b"],
		["an unknown target kind", "type=target&kind=prompt&target=x"],
		["a control character", "type=target&kind=tool&target=a%00b"],
	])("refuses %s", (_label, q) => {
		expect(parseLiveNodeRef(qs(q)).ok).toBe(false);
	});
});

// SHIELD: live drill-down — an agent's or computer's calls to one counterpart.
describe("narrowing to one counterpart", () => {
	it("reads via_kind and via_name for an agent or a computer", () => {
		expect(parseLiveNodeRef(qs("type=computer&source=db-a&host=h&via_kind=tool&via_name=Bash"))).toMatchObject({
			ok: true,
			value: { type: "computer", via: { kind: "tool", name: "Bash" } },
		});
		expect(parseLiveNodeRef(qs("type=agent&source=db-a&env=&service=s&via_kind=model&via_name=gpt-4o"))).toMatchObject({ ok: true });
	});

	it.each([
		["only one half", "type=computer&source=db-a&host=h&via_kind=tool"],
		["an unknown kind", "type=computer&source=db-a&host=h&via_kind=prompt&via_name=x"],
		["a control character", "type=computer&source=db-a&host=h&via_kind=tool&via_name=a%00b"],
		["a target", "type=target&kind=tool&target=Bash&via_kind=tool&via_name=Bash"],
	])("refuses %s", (_label, q) => {
		expect(parseLiveNodeRef(qs(q)).ok).toBe(false);
	});

	it("adds the counterpart to the span predicate, escaped", () => {
		const where = nodeSpanPredicate({ type: "computer", sourceId: "db-a", collectorId: "c-1", hostName: "", via: { kind: "tool", name: "Ba'sh" } }, 60)!;
		expect(where).toContain("ResourceAttributes['shield360.collector.id'] = 'c-1'");
		expect(where).toContain("('tool', 'Ba\\'sh')");
	});

	it("reads what each recent call acted on", () => {
		const where = nodeSpanPredicate({ type: "computer", sourceId: "db-a", collectorId: "c-1", hostName: "" }, 60)!;
		expect(buildNodeSpanQueries({ type: "computer", sourceId: "db-a", collectorId: "c-1", hostName: "" }, where, 10).recent).toContain("AS subject");
	});
});

describe("queries", () => {
	it("scopes an agent to its service, environment and non-collector spans, escaped", () => {
		const where = nodeSpanPredicate({ type: "agent", sourceId: "db-a", environment: "production", service: "x' OR 1=1" }, 300)!;
		expect(where).toContain("ServiceName = 'x\\' OR 1=1'");
		expect(where).toContain("ResourceAttributes['shield360.collector.id'] = ''");
		expect(where).toContain("INTERVAL 300 SECOND");
	});

	it("scopes a computer to its collector id, or its host when there is none", () => {
		expect(nodeSpanPredicate({ type: "computer", sourceId: "db-a", collectorId: "c-1", hostName: "h" }, 60)).toContain(
			"ResourceAttributes['shield360.collector.id'] = 'c-1'"
		);
		expect(nodeSpanPredicate({ type: "computer", sourceId: "db-a", collectorId: "", hostName: "h" }, 60)).toContain(
			"ResourceAttributes['host.name'] = 'h'"
		);
	});

	it("has no span query for an AI service, which only the collector sees", () => {
		expect(nodeSpanPredicate({ type: "target", kind: "service", target: "ChatGPT" }, 60)).toBeNull();
	});

	it("filters every collector query by the source's own tenant", () => {
		const q = buildNodeCollectorQueries({ type: "computer", sourceId: "db-a", collectorId: "c-1", hostName: "" }, "db-a", 300);
		for (const text of [q.device, q.usage, q.sites, q.network]) {
			expect(text).toContain("database_config_id = 'db-a'");
			expect(text).toContain("collector_id = 'c-1'");
		}
	});

	it("reads a provider's network observations for its API host", () => {
		const q = buildNodeCollectorQueries({ type: "target", kind: "host", target: "api.anthropic.com" }, "db-a", 300);
		expect(q.network).toContain("provider IN ('anthropic')");
		expect(q.usage).toBeNull();
	});

	it("opens an AI provider's API, drawn as an AI service, from its spans and its network observations", () => {
		const ref = { type: "target" as const, kind: "service" as const, target: "api.openai.com" };
		const where = nodeSpanPredicate(ref, 300)!;
		expect(where).toContain("('host', 'api.openai.com')");
		const q = buildNodeCollectorQueries(ref, "db-a", 300);
		expect(q.network).toContain("provider IN ('openai')");
		expect(q.usage).toBeNull();
		expect(q.sites).toBeNull();
	});
});

describe("getLiveNodeDetail", () => {
	const alpha = source("db-a", "Alpha", true);
	const beta = source("db-b", "Beta");

	it("refuses an agent in a database the caller was not given", async () => {
		const detail = await getLiveNodeDetail(
			{ type: "agent", sourceId: "db-evil", environment: "production", service: "x" },
			"5m",
			[alpha, beta],
			false
		);
		expect(detail).toBeNull();
		expect(mockQuery).not.toHaveBeenCalled();
	});

	it("reads only the agent's own database", async () => {
		mockQuery.mockResolvedValue({ json: async () => [] });
		await getLiveNodeDetail({ type: "agent", sourceId: "db-b", environment: "production", service: "x" }, "5m", [alpha, beta], false);
		expect(new Set(mockQuery.mock.calls.map((c) => c[0]))).toEqual(new Set(["db-b"]));
		expect(mockQuery.mock.calls.some((c) => String(c[1]).includes("shield360_collector_"))).toBe(false);
	});

	it("merges a target across projects and labels calls with their project", async () => {
		mockQuery.mockImplementation(async (db: string, q: string) => ({
			json: async () => {
				if (q.includes("uniq(TraceId)")) return [{ calls: db === "db-a" ? 3 : 7, errors: 1, traces: 2, p50_ms: db === "db-a" ? 5 : 9, p95_ms: 20, input_tokens: 0, output_tokens: 0, cost: 0, first_ms: 1, last_ms: 2 }];
				if (q.includes("ORDER BY Timestamp DESC")) return [{ ts_ms: db === "db-a" ? 10 : 20, name: "chat", counterpart: "bot", duration_ms: 4, is_error: 0, span_id: `s-${db}` }];
				return [];
			},
		}));
		const detail = await getLiveNodeDetail({ type: "target", kind: "model", target: "gpt-5.5" }, "15m", [alpha, beta], false);
		expect(detail!.summary).toMatchObject({ calls: 10, errors: 2, p50Ms: 9 });
		expect(detail!.recent.map((r) => [r.projectName, r.isCurrentProject])).toEqual([
			["Beta", false],
			["Alpha", true],
		]);
		expect(detail!.timeline.length).toBeGreaterThan(20);
		expect(detail!.collector).toBeUndefined();
	});

	it("reports a database that fails without failing the whole answer", async () => {
		mockQuery.mockImplementation(async (db: string) => {
			if (db === "db-b") throw new Error("connection refused");
			return { json: async () => [] };
		});
		const detail = await getLiveNodeDetail({ type: "target", kind: "tool", target: "Bash" }, "5m", [alpha, beta], false);
		expect(detail!.sources).toEqual([
			{ projectName: "Alpha", ok: true },
			{ projectName: "Beta", ok: false },
		]);
	});
});

describe("sessions", () => {
	const alpha = source("db-a", "Alpha", true);
	const beta = source("db-b", "Beta");
	const agent = { type: "agent" as const, sourceId: "db-a", environment: "production", service: "claude-code" };
	const isSessionsQuery = (q: string) => q.includes("session_root_span_id");
	const sessionRow = {
		session_id: "sess-1234567890",
		vendor: "claude-code",
		user: "ryan@example.com",
		started_at: "2026-09-29T10:00:00Z",
		ended_at: "2026-09-29T10:05:00Z",
		duration_ms: 300000,
		cost_usd: 1.25,
		outcome: "unknown",
		model: "claude-fable-5-1",
		total_tokens: 1000,
		trace_id: "t-1",
		session_root_span_id: "root-1",
	};

	it("groups a node's own spans into coding sessions, and has none for a target", () => {
		const where = nodeSpanPredicate(agent, 300);
		const q = buildNodeSessionsQuery(agent, where)!;
		expect(q).toContain(where!);
		expect(q).toContain("ServiceName = 'claude-code'");
		expect(q).toContain("coding_agent.session.id");
		expect(q).toContain("HAVING is_subagent = 0");
		expect(q).toContain("LIMIT 20");
		const target = { type: "target" as const, kind: "model" as const, target: "gpt-5.5" };
		expect(buildNodeSessionsQuery(target, nodeSpanPredicate(target, 300))).toBeNull();
	});

	it("reads sessions only from the node's own database, and only when asked", async () => {
		mockQuery.mockImplementation(async (_db: string, q: string) => ({ json: async () => (isSessionsQuery(q) ? [sessionRow] : []) }));
		const without = await getLiveNodeDetail(agent, "5m", [alpha, beta], false);
		expect(without!.sessions).toBeUndefined();
		expect(mockQuery.mock.calls.some((c) => isSessionsQuery(String(c[1])))).toBe(false);

		mockQuery.mockClear();
		const withSessions = await getLiveNodeDetail(agent, "5m", [alpha, beta], false, { includeSessions: true });
		const sessionReads = mockQuery.mock.calls.filter((c) => isSessionsQuery(String(c[1])));
		expect(sessionReads.map((c) => c[0])).toEqual(["db-a"]);
		expect(withSessions!.sessions).toEqual([
			expect.objectContaining({
				sessionId: "sess-1234567890",
				vendor: "claude-code",
				// No role to view people: the person stays hidden.
				user: "",
				model: "claude-fable-5-1",
				startedMs: Date.parse("2026-09-29T10:00:00Z"),
				outcome: "unknown",
				cost: 1.25,
				spanId: "root-1",
				traceId: "t-1",
				projectName: "Alpha",
				isCurrentProject: true,
			}),
		]);
	});

	it("names the person only for a role that may view computers and people", async () => {
		mockQuery.mockImplementation(async (_db: string, q: string) => ({ json: async () => (isSessionsQuery(q) ? [sessionRow] : []) }));
		const detail = await getLiveNodeDetail(agent, "5m", [alpha], true, { includeSessions: true });
		expect(detail!.sessions![0].user).toBe("ryan@example.com");
	});

	it("never reads sessions for a node in a database the caller was not given", async () => {
		const detail = await getLiveNodeDetail({ ...agent, sourceId: "db-evil" }, "5m", [alpha, beta], true, { includeSessions: true });
		expect(detail).toBeNull();
		expect(mockQuery).not.toHaveBeenCalled();
	});

	it("marks another project's sessions so they can't be opened here", async () => {
		mockQuery.mockImplementation(async (_db: string, q: string) => ({ json: async () => (isSessionsQuery(q) ? [sessionRow] : []) }));
		const detail = await getLiveNodeDetail({ ...agent, sourceId: "db-b" }, "5m", [alpha, beta], false, { includeSessions: true });
		expect(detail!.sessions![0]).toMatchObject({ projectName: "Beta", isCurrentProject: false });
	});

	it("keeps the rest of the node when the sessions read fails", async () => {
		mockQuery.mockImplementation(async (_db: string, q: string) => {
			if (isSessionsQuery(q)) throw new Error("unknown column");
			if (q.includes("uniq(TraceId)")) return { json: async () => [{ calls: 4, errors: 0, traces: 1 }] };
			return { json: async () => [] };
		});
		const detail = await getLiveNodeDetail(agent, "5m", [alpha], false, { includeSessions: true });
		expect(detail!.summary.calls).toBe(4);
		expect(detail!.sources).toEqual([{ projectName: "Alpha", ok: true }]);
		expect(detail!.sessions).toEqual([]);
		expect(detail!.sessionsFailed).toBe(true);
	});

	it("never lists sessions for a target", async () => {
		mockQuery.mockResolvedValue({ json: async () => [] });
		const detail = await getLiveNodeDetail({ type: "target", kind: "tool", target: "Bash" }, "5m", [alpha, beta], false, {
			includeSessions: true,
		});
		expect(detail!.sessions).toBeUndefined();
		expect(mockQuery.mock.calls.some((c) => isSessionsQuery(String(c[1])))).toBe(false);
	});
});
