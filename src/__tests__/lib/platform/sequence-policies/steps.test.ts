/**
 * @jest-environment node
 *
 * SHIELD: a violation's full calls — the trace lookup is held to the
 * violation's session, time and tool steps, never runs on an unsafe value,
 * and the recorded bodies are laid out as command and output.
 */

jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { getViolationSteps, violationStepsSql } from "@/lib/platform/sequence-policies/steps";
import { argumentParts, resultParts } from "@/lib/platform/sequence-policies/step-body";
import type { ViolationRow } from "@/lib/platform/sequence-policies/violations";

const base = {
	sessionId: "sess-1",
	occurredAt: "2026-10-27 15:23:00.000",
	matched: [
		{ id: "toolu_1", ts: 1, type: "ToolCall" },
		{ id: "u1", ts: 2, type: "Message" },
		{ id: "toolu_2", ts: 3, type: "ToolCall" },
	],
};

describe("violationStepsSql", () => {
	it("looks up only the tool steps, in the violation's session and time", () => {
		const sql = violationStepsSql(base)!;
		expect(sql).toContain("SpanName = 'coding_agent.tool.call'");
		expect(sql).toContain("SpanAttributes['coding_agent.session.id'] = 'sess-1'");
		expect(sql).toContain("IN ('toolu_1', 'toolu_2')");
		expect(sql).toContain("toDateTime64('2026-10-27 15:23:00.000', 9) - INTERVAL 1 DAY");
	});

	it("escapes the session and drops step ids that are not plain", () => {
		const sql = violationStepsSql({ ...base, sessionId: "a'b", matched: [{ id: "x' OR 1=1 --", ts: 1, type: "ToolCall" }, { id: "ok", ts: 2, type: "ToolCall" }] })!;
		expect(sql).toContain("'a\\'b'");
		expect(sql).not.toContain("OR 1=1");
		expect(sql).toContain("IN ('ok')");
	});

	it("runs nothing without a tool step, a session or a well-formed time", () => {
		expect(violationStepsSql({ ...base, matched: [{ id: "u1", ts: 1, type: "Message" }] })).toBeNull();
		expect(violationStepsSql({ ...base, sessionId: "" })).toBeNull();
		expect(violationStepsSql({ ...base, occurredAt: "now()" })).toBeNull();
	});
});

describe("getViolationSteps", () => {
	it("keeps the latest span with content per step, and reads from the caller's tenant", async () => {
		(intelligenceDataCollector as jest.Mock).mockResolvedValueOnce({
			data: [
				{ span_id: "s2", trace_id: "t", call_id: "toolu_1", arguments: "", result: "" },
				{ span_id: "s1", trace_id: "t", call_id: "toolu_1", arguments: '{"command":"ls"}', result: "" },
				{ span_id: "s0", trace_id: "t", call_id: "toolu_1", arguments: '{"command":"old"}', result: "" },
			],
			err: null,
		});
		const steps = await getViolationSteps("cfg_a", base as unknown as ViolationRow);
		expect(Object.keys(steps)).toEqual(["toolu_1"]);
		expect(steps.toolu_1.spanId).toBe("s1");
		expect((intelligenceDataCollector as jest.Mock).mock.calls[0][2]).toBe("cfg_a");
	});
});

describe("step bodies", () => {
	it("shows a shell call as its command, and its other arguments apart", () => {
		expect(argumentParts('{"command":"sed -n 1,2p f"}')).toEqual([{ kind: "command", text: "sed -n 1,2p f" }]);
		const parts = argumentParts('{"command":"ls","description":"List"}');
		expect(parts[0]).toEqual({ kind: "command", text: "ls" });
		expect(parts[1].kind).toBe("arguments");
		expect(argumentParts('{"command":["git","status"]}')).toEqual([{ kind: "command", text: "git status" }]);
	});

	it("shows output and errors, and anything else as recorded", () => {
		expect(resultParts('{"stdout":"ok","stderr":"warn","interrupted":false}')).toEqual([
			{ kind: "output", text: "ok" },
			{ kind: "errors", text: "warn" },
		]);
		expect(resultParts('"plain"')).toEqual([{ kind: "output", text: "plain" }]);
		expect(resultParts('{"stdout":"cut')).toEqual([{ kind: "output", text: '{"stdout":"cut' }]);
		expect(argumentParts('{"path":"a"')).toEqual([{ kind: "arguments", text: '{"path":"a"' }]);
		expect(resultParts("")).toEqual([]);
	});
});
