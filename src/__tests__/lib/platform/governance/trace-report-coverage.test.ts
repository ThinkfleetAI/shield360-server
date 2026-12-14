// SHIELD: the governance report reads the whole trace (not the hierarchy
// view's 5000-span page) and says so when a trace is longer than it covers.
const mockGetTraceHierarchy = jest.fn();
jest.mock("@/lib/platform/traces/read", () => ({
	getTraceHierarchy: (...args: unknown[]) => mockGetTraceHierarchy(...args),
}));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(async () => ({ err: null, data: [] })),
}));
jest.mock("@/lib/platform/rule-engine/evaluate", () => ({
	evaluateRules: jest.fn(async () => ({ matchingRuleIds: [], entities: [] })),
}));
jest.mock("@/lib/platform/governance/otter-findings", () => ({
	loadOtterSecurityFindings: jest.fn(async () => ({ findings: [] })),
}));

import { buildTraceGovernanceReport } from "@/lib/platform/governance/trace-report";

function toolSpan(spanId: string, minute: number) {
	return {
		TraceId: "t1",
		SpanId: spanId,
		ParentSpanId: "root",
		SpanName: "coding_agent.tool.call",
		Timestamp: `2026-10-14T02:${String(minute).padStart(2, "0")}:00.000Z`,
		Duration: 0,
		SpanAttributes: {
			"coding_agent.session.id": "sess-1",
			"gen_ai.tool.name": "ToolSearch",
			"gen_ai.tool.args": "{\"query\":\"select:Read\"}",
		},
		ResourceAttributes: {},
		children: [],
	};
}

function tree() {
	return {
		TraceId: "t1",
		SpanId: "root",
		ParentSpanId: "",
		SpanName: "coding_agent.session",
		Timestamp: "2026-10-12T18:26:00.000Z",
		Duration: 0,
		SpanAttributes: { "coding_agent.session.id": "sess-1" },
		ResourceAttributes: {},
		children: [toolSpan("a", 1), toolSpan("b", 2), toolSpan("c", 3)],
	};
}

describe("buildTraceGovernanceReport span coverage", () => {
	beforeEach(() => mockGetTraceHierarchy.mockReset());

	it("asks for the whole trace", async () => {
		mockGetTraceHierarchy.mockResolvedValue({
			err: null,
			record: tree(),
			hierarchy: { total: 4, offset: 0, limit: 5000, shown: 4 },
		});
		const { report } = await buildTraceGovernanceReport("c", { traceId: "t1" });
		expect(mockGetTraceHierarchy).toHaveBeenCalledWith("c", {
			traceId: "t1",
			environment: undefined,
			wholeTrace: true,
		});
		expect(report?.span_coverage).toBeUndefined();
		expect(report?.analysis_limited).toBeUndefined();
		// A loop late in the session is still judged.
		expect(report?.harness.agent_loop).toBeTruthy();
	});

	it("reports how much of a trace past the cap it covered", async () => {
		mockGetTraceHierarchy.mockResolvedValue({
			err: null,
			record: tree(),
			hierarchy: { total: 120000, offset: 0, limit: 5000, shown: 50000 },
		});
		const { report } = await buildTraceGovernanceReport("c", { traceId: "t1" });
		expect(report?.span_coverage).toEqual({ analysed: 50000, total: 120000 });
		expect(report?.analysis_limited).toBe(true);
	});
});
