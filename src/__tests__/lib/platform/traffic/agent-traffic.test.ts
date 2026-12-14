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

import { intelligenceDataCollector } from "@/lib/platform/common";
import {
	buildEdgeWhere,
	buildTargetsQuery,
	fillTimeline,
	foldTargets,
	getAgentTraffic,
	getTrafficEdge,
	type TrafficTarget,
} from "@/lib/platform/traffic/agent-traffic";
import { TRAFFIC_TARGETS_SQL, trafficTargetPredicate } from "@/lib/platform/traffic/targets";

const collector = intelligenceDataCollector as jest.Mock;
const WINDOW = { start: new Date("2026-09-29T10:00:00Z"), end: new Date("2026-09-29T11:00:00Z") };
const SCOPE = { serviceName: "support-bot", environment: "production" };

function target(kind: TrafficTarget["kind"], name: string, calls: number): TrafficTarget {
	return {
		id: `${kind}:${name}`,
		kind,
		target: name,
		provider: "",
		calls,
		errors: 0,
		p50Ms: 1,
		inputTokens: 0,
		outputTokens: 0,
		cost: 0,
		firstSeenMs: calls,
		lastSeenMs: calls,
	};
}

beforeEach(() => collector.mockReset());

describe("traffic SQL", () => {
	it("scopes to the agent's service, environment and window", () => {
		const q = buildTargetsQuery(SCOPE, WINDOW);
		expect(q).toContain("ServiceName = 'support-bot'");
		expect(q).toContain("ResourceAttributes['deployment.environment'] = 'production'");
		expect(q).toContain("parseDateTimeBestEffort('2026-09-29T10:00:00.000Z')");
		expect(q).toContain(`ARRAY JOIN ${TRAFFIC_TARGETS_SQL} AS t`);
	});

	it("escapes the service name", () => {
		expect(buildTargetsQuery({ serviceName: "x' OR 1=1 --" }, WINDOW)).toContain("ServiceName = 'x\\' OR 1=1 --'");
	});

	it("escapes an edge's target", () => {
		expect(trafficTargetPredicate("tool", "a'b", (v) => v.replace(/'/g, "\\'"))).toContain("('tool', 'a\\'b')");
		expect(buildEdgeWhere({ ...WINDOW, kind: "tool", target: "it's" }, SCOPE)).toContain("('tool', 'it\\'s')");
	});

	it("counts tokens and cost only on model spokes", () => {
		const q = buildTargetsQuery(SCOPE, WINDOW);
		expect(q).toMatch(/sumIf\([^\n]*gen_ai\.usage\.cost[^\n]*t\.1 = 'model'\) AS cost/);
	});
});

describe("foldTargets", () => {
	it("keeps busy targets and folds the tail of a kind into one node", () => {
		const tools = Array.from({ length: 5 }, (_, i) => target("tool", `t${i}`, 10 - i));
		const out = foldTargets([...tools, target("model", "gpt-4o", 3)], 3);
		const outTools = out.filter((t) => t.kind === "tool");
		expect(outTools.map((t) => t.target)).toEqual(["t0", "t1", ""]);
		expect(outTools[2]).toMatchObject({ id: "tool:__other__", folded: 3, calls: 8 + 7 + 6 });
		expect(out.find((t) => t.kind === "model")?.target).toBe("gpt-4o");
	});

	it("leaves a kind alone when it fits", () => {
		expect(foldTargets([target("host", "a", 1)], 3)).toHaveLength(1);
	});
});

describe("fillTimeline", () => {
	it("fills empty buckets across the window", () => {
		const start = WINDOW.start.getTime();
		const out = fillTimeline([{ t: start + 600_000, spans: 4, errors: 1 }], WINDOW, 600);
		expect(out).toHaveLength(7);
		expect(out[1]).toEqual({ t: start + 600_000, spans: 4, errors: 1 });
		expect(out[0].spans).toBe(0);
	});
});

describe("getAgentTraffic", () => {
	it("reads the caller's database and assembles targets, totals and timeline", async () => {
		collector.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("ARRAY JOIN")) {
				return {
					data: [
						{ kind: "model", target: "gpt-4o", provider: "openai", calls: "3", errors: "1", p50_ms: 20, input_tokens: 30, output_tokens: 9, cost: 0.02, first_ms: 1, last_ms: 2 },
					],
				};
			}
			if (query.includes("uniq(TraceId)")) return { data: [{ spans: 10, traces: 4, errors: 1, cost: 0.02 }] };
			return { data: [] };
		});
		const traffic = await getAgentTraffic(SCOPE, WINDOW, "db-9");
		expect(collector.mock.calls.every((c) => c[2] === "db-9")).toBe(true);
		expect(traffic.targets[0]).toMatchObject({ id: "model:gpt-4o", provider: "openai", calls: 3, errors: 1, cost: 0.02 });
		expect(traffic.totals).toEqual({ spans: 10, traces: 4, errors: 1, cost: 0.02 });
		expect(traffic.timeline.length).toBeGreaterThan(0);
		expect(traffic.truncated).toBe(false);
	});

	it("fails loudly when ClickHouse fails rather than drawing an empty map", async () => {
		collector.mockResolvedValue({ err: "boom", data: [] });
		await expect(getAgentTraffic(SCOPE, WINDOW)).rejects.toThrow("boom");
	});
});

describe("getTrafficEdge", () => {
	it("returns ids and timings only, with spend on model edges", async () => {
		collector.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("quantile(0.95)")) return { data: [{ calls: 2, errors: 1, p50_ms: 5, p95_ms: 9, input_tokens: 0, output_tokens: 0, cost: 0 }] };
			if (query.includes("GROUP BY name")) return { data: [{ name: "chat", calls: 2 }] };
			return { data: [{ trace_id: "t1", span_id: "s1", span_name: "chat", ts_ms: 5, duration_ms: 3, is_error: 1 }] };
		});
		const edge = await getTrafficEdge({ ...WINDOW, kind: "tool", target: "search" }, SCOPE, "db-9");
		expect(edge.summary).toMatchObject({ calls: 2, errors: 1, p95Ms: 9 });
		expect(edge.recent[0]).toEqual({ traceId: "t1", spanId: "s1", spanName: "chat", timestampMs: 5, durationMs: 3, error: true });
		const summaryQuery = collector.mock.calls.map((c) => c[0].query).find((q: string) => q.includes("quantile(0.95)"));
		expect(summaryQuery).not.toContain("gen_ai.usage.cost");
		expect(summaryQuery).not.toMatch(/SpanAttributes\['gen_ai\.(prompt|completion)'\]/);
	});
});
