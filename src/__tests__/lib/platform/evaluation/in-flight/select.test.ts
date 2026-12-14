/**
 * @jest-environment node
 *
 * SHIELD: in-flight evaluation — only spans an evaluation applies to (a
 * supported operation, with a prompt or response, inside the sample) are
 * handed on; the rest are not.
 */
import { selectSpans, promptAndResponse, MAX_CONTENT_CHARS } from "@/lib/platform/evaluation/in-flight/select";
import { shouldAutoEvaluateSpan } from "@/lib/platform/evaluation/sampling";
import type { InFlightSpan } from "@/lib/platform/retention/in-flight";

const span = (spanId: string, over: Partial<InFlightSpan> = {}): InFlightSpan => ({
	traceId: "a".repeat(32),
	spanId,
	name: "chat",
	kind: "3",
	statusCode: "1",
	startTime: "2026-10-01 10:00:00.000000000",
	attributes: { "gen_ai.operation.name": "chat", "gen_ai.request.model": "gpt-4o" },
	resourceAttributes: { "service.name": "svc" },
	content: [
		{ family: "prompt", key: "gen_ai.input.messages", location: "span", text: "hello" },
		{ family: "prompt", key: "gen_ai.output.messages", location: "span", text: "hi there" },
	],
	...over,
});

it("selects chat spans with content and reads the prompt and response", () => {
	const { evaluate, skipped } = selectSpans([span("1111111111111111")], 1);
	expect(skipped).toEqual([]);
	expect(evaluate).toHaveLength(1);
	expect(evaluate[0]).toMatchObject({ spanId: "1111111111111111", prompt: "hello", response: "hi there", serviceName: "svc" });
});

it("leaves out spans of other operations and spans without a prompt or response", () => {
	const embed = span("2222222222222222", { attributes: { "gen_ai.operation.name": "embeddings" } });
	const toolOnly = span("3333333333333333", { content: [{ family: "tool", key: "gen_ai.tool.call.arguments", location: "span", text: "{}" }] });
	const noOp = span("4444444444444444", { attributes: {} });
	expect(selectSpans([embed, toolOnly, noOp], 1)).toEqual({ evaluate: [], skipped: [] });
});

it("samples by the same span-id hash as the scheduled path, and reports what it skipped without content", () => {
	const ids = Array.from({ length: 40 }, (_, i) => (i + 1).toString(16).padStart(16, "0"));
	const { evaluate, skipped } = selectSpans(ids.map((id) => span(id)), 0.5);
	expect(evaluate.map((c) => c.spanId)).toEqual(ids.filter((id) => shouldAutoEvaluateSpan(id, 0.5)));
	expect(skipped.map((r) => r.spanId)).toEqual(ids.filter((id) => !shouldAutoEvaluateSpan(id, 0.5)));
	for (const ref of skipped) expect(Object.keys(ref).sort()).toEqual(["serviceName", "spanId", "startTime", "traceId"]);
	expect(selectSpans(ids.map((id) => span(id)), 0).evaluate).toEqual([]);
});

it("falls back to span events and bounds what it keeps", () => {
	const long = "x".repeat(MAX_CONTENT_CHARS + 50);
	const s = span("5555555555555555", {
		content: [
			{ family: "prompt", key: "gen_ai.prompt", location: "event", text: long },
			{ family: "prompt", key: "gen_ai.completion", location: "event", text: "done" },
		],
	});
	expect(promptAndResponse(s)).toEqual({ prompt: long, response: "done" });
	expect(selectSpans([s], 1).evaluate[0].prompt).toHaveLength(MAX_CONTENT_CHARS);
});
