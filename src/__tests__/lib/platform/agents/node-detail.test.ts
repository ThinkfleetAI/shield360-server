/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));
jest.mock("@/lib/platform/agents/logger", () => ({
	agentsLogger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import {
	NODE_DETAIL_LIMITS,
	NodeDetailQueryError,
	buildNodeDetailQueries,
	getNodeDetail,
	isValidAgentKey,
	parseNodeDetailInput,
	type NodeDetailInput,
} from "@/lib/platform/agents/node-detail";
import { intelligenceDataCollector } from "@/lib/platform/common";

const collector = jest.mocked(intelligenceDataCollector);

const START = new Date("2026-09-26T00:00:00.000Z");
const END = new Date("2026-09-27T00:00:00.000Z");

function input(overrides: Partial<NodeDetailInput> = {}): NodeDetailInput {
	return { name: "chat gpt-4o", kind: "span", start: START, end: END, ...overrides };
}

const scope = { serviceName: "support-bot", environment: "production" };

function params(query: Record<string, string>) {
	return new URLSearchParams(query);
}

describe("parseNodeDetailInput", () => {
	const now = new Date("2026-09-27T12:00:00.000Z");

	it("accepts a span name and defaults to the last 24 hours", () => {
		const result = parseNodeDetailInput(params({ name: "chat" }), now);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.kind).toBe("span");
		expect(result.value.end).toEqual(now);
		expect(now.getTime() - result.value.start.getTime()).toBe(24 * 60 * 60 * 1000);
		expect(result.value.versionHash).toBeUndefined();
	});

	it("accepts a tool node with an explicit window and version", () => {
		const result = parseNodeDetailInput(
			params({
				name: "lookup_weather",
				kind: "tool",
				start: START.toISOString(),
				end: END.toISOString(),
				versionHash: "abc123",
			}),
			now
		);
		expect(result).toEqual({
			ok: true,
			value: { name: "lookup_weather", kind: "tool", start: START, end: END, versionHash: "abc123" },
		});
	});

	it.each([
		["missing name", {}],
		["blank name", { name: "   " }],
		["overlong name", { name: "x".repeat(NODE_DETAIL_LIMITS.maxNameLength + 1) }],
		["control characters", { name: "chat\u0000" }],
		["unknown kind", { name: "chat", kind: "llm" }],
		["only a start", { name: "chat", start: START.toISOString() }],
		["unparseable dates", { name: "chat", start: "yesterday", end: "today" }],
		["start after end", { name: "chat", start: END.toISOString(), end: START.toISOString() }],
		[
			"a window over the cap",
			{ name: "chat", start: "2026-01-01T00:00:00Z", end: "2026-09-01T00:00:00Z" },
		],
		["a malformed version", { name: "chat", versionHash: "abc' OR 1=1" }],
	])("refuses %s", (_label, query) => {
		const result = parseNodeDetailInput(params(query as Record<string, string>), now);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error).toEqual(expect.any(String));
		expect(result.error.length).toBeGreaterThan(0);
	});
});

describe("isValidAgentKey", () => {
	it("accepts agent keys and refuses anything else", () => {
		expect(isValidAgentKey("0123456789abcdef")).toBe(true);
		expect(isValidAgentKey("abc'def")).toBe(false);
		expect(isValidAgentKey("../etc")).toBe(false);
		expect(isValidAgentKey("")).toBe(false);
		expect(isValidAgentKey(undefined)).toBe(false);
	});
});

describe("buildNodeDetailQueries", () => {
	it("scopes every query to the agent's service, environment, window and span name", () => {
		const queries = buildNodeDetailQueries(input(), scope);
		for (const sql of [queries.summary, queries.models, queries.examples]) {
			expect(sql).toContain("FROM otel_traces");
			expect(sql).toContain("ServiceName = 'support-bot'");
			expect(sql).toContain("ResourceAttributes['deployment.environment'] = 'production'");
			expect(sql).toContain(`Timestamp >= parseDateTimeBestEffort('${START.toISOString()}')`);
			expect(sql).toContain(`Timestamp <= parseDateTimeBestEffort('${END.toISOString()}')`);
			expect(sql).toContain("SpanName = 'chat gpt-4o'");
		}
		expect(queries.slowest).toBeUndefined();
	});

	it("adds the version clause when a version is active", () => {
		const queries = buildNodeDetailQueries(input(), {
			...scope,
			versionFilter: {
				versionHash: "v1",
				firstSeen: "2026-09-01 00:00:00",
				lastSeen: "2026-09-27 00:00:00",
				hasAttributeSpans: true,
			},
		});
		expect(queries.summary).toContain("SpanAttributes['shield360.agent.version_hash'] = 'v1'");
	});

	it("matches tool nodes on the recorded tool name and asks for the slowest calls", () => {
		const queries = buildNodeDetailQueries(input({ name: "lookup_weather", kind: "tool" }), scope);
		expect(queries.summary).toContain(
			"has(arrayMap(s -> trimBoth(s), splitByString(',', SpanAttributes['gen_ai.tool.name'])), 'lookup_weather')"
		);
		expect(queries.summary).not.toContain("SpanName = ");
		expect(queries.slowest).toContain("ORDER BY Duration DESC");
		expect(queries.slowest).toContain(`LIMIT ${NODE_DETAIL_LIMITS.slowest}`);
	});

	it("escapes every interpolated value", () => {
		const queries = buildNodeDetailQueries(
			input({ name: "x' OR '1'='1" }),
			{ serviceName: "svc'--", environment: "prod\\'" }
		);
		expect(queries.summary).toContain("SpanName = 'x\\' OR \\'1\\'=\\'1'");
		expect(queries.summary).toContain("ServiceName = 'svc\\'--'");
		expect(queries.summary).toContain("= 'prod\\\\\\''");
		expect(queries.summary).not.toContain("'x' OR '1'='1'");
	});

	it("caps every list", () => {
		const queries = buildNodeDetailQueries(input(), scope);
		expect(queries.examples).toContain(`LIMIT ${NODE_DETAIL_LIMITS.examples}`);
		expect(queries.models).toContain(`LIMIT ${NODE_DETAIL_LIMITS.models}`);
		expect(NODE_DETAIL_LIMITS.examples).toBe(10);
	});

	it("never selects message content", () => {
		const queries = buildNodeDetailQueries(input({ kind: "tool" }), scope);
		const all = Object.values(queries).join("\n");
		expect(all).not.toMatch(/gen_ai\.(prompt|completion|content|input\.messages|output\.messages)/);
		expect(all).not.toMatch(/SELECT\s+\*/);
		expect(all).not.toMatch(/SpanAttributes\s+AS|\bEvents\b/);
	});
});

describe("getNodeDetail", () => {
	beforeEach(() => collector.mockReset());

	it("runs the queries against the given database and shapes the result", async () => {
		collector.mockImplementation(async ({ query = "" }: { query?: string }) => {
			if (query.includes("AS llm_calls")) {
				return { data: [{ calls: "40", errors: "4", p50_ms: 120.5, p95_ms: 900, llm_calls: "40" }] };
			}
			if (query.includes("GROUP BY model")) {
				return {
					data: [{ model: "gpt-4o", calls: 40, input_tokens: 1200, output_tokens: 300, cost: 0.0123 }],
				};
			}
			return {
				data: Array.from({ length: 25 }, (_, i) => ({
					trace_id: `t${i}`,
					span_id: `s${i}`,
					timestamp_ms: 1790000000000 + i,
					duration_ms: 10 + i,
					status_code: i === 0 ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK",
				})),
			};
		});

		const detail = await getNodeDetail(input(), scope, "db-7");

		expect(collector).toHaveBeenCalledTimes(3);
		for (const call of collector.mock.calls) {
			expect(call[1]).toBe("query");
			expect(call[2]).toBe("db-7");
		}
		expect(detail.summary).toEqual({
			calls: 40,
			errors: 4,
			errorRate: 0.1,
			p50Ms: 120.5,
			p95Ms: 900,
			llmCalls: 40,
		});
		expect(detail.models).toEqual([
			{ model: "gpt-4o", calls: 40, inputTokens: 1200, outputTokens: 300, cost: 0.0123 },
		]);
		expect(detail.examples).toHaveLength(NODE_DETAIL_LIMITS.examples);
		expect(detail.examples[0]).toEqual({
			traceId: "t0",
			spanId: "s0",
			timestampMs: 1790000000000,
			durationMs: 10,
			statusCode: "STATUS_CODE_ERROR",
			error: true,
		});
		expect(detail.examples[1].error).toBe(false);
		expect(detail.slowest).toEqual([]);
	});

	it("returns zeros for an empty window", async () => {
		collector.mockResolvedValue({ data: [] });
		const detail = await getNodeDetail(input(), scope);
		expect(detail.summary.calls).toBe(0);
		expect(detail.summary.errorRate).toBe(0);
		expect(detail.examples).toEqual([]);
	});

	it("fails loudly when a query fails", async () => {
		collector.mockResolvedValue({ err: "boom" });
		await expect(getNodeDetail(input(), scope)).rejects.toBeInstanceOf(NodeDetailQueryError);
	});
});
