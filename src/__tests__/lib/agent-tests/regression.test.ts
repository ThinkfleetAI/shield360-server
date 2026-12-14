/**
 * @jest-environment node
 */
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));

import { outcomeOf, regressions, testKey, testKeys } from "@/lib/agent-tests/regression";
import { usageSpans, priceUsage } from "@/lib/agent-tests/cost";
import { graderMessages, isModelSpec } from "@/lib/agent-tests/model";

describe("test keys", () => {
	it("is stable across key order and distinguishes inputs", () => {
		expect(testKey("t", { a: 1, b: 2 })).toBe(testKey("t", { b: 2, a: 1 }));
		expect(testKey("t", { a: 1 })).not.toBe(testKey("t", { a: 2 }));
		expect(testKey("t", {})).not.toBe(testKey("u", {}));
	});

	it("keeps duplicates apart", () => {
		const keys = testKeys([
			{ description: "same", vars: {} },
			{ description: "same", vars: {} },
		]);
		expect(new Set(keys).size).toBe(2);
		expect(keys[1]).toBe(`${keys[0]}#2`);
	});
});

describe("regressions", () => {
	it("counts only tests that passed before and do not now", () => {
		const previous = [
			{ testKey: "a", outcome: "pass" },
			{ testKey: "b", outcome: "fail" },
			{ testKey: "c", outcome: "pass" },
		];
		const current = [
			{ testKey: "a", outcome: "fail", description: "A" },
			{ testKey: "b", outcome: "fail", description: "B" },
			{ testKey: "c", outcome: "error", description: "C" },
			{ testKey: "d", outcome: "fail", description: "new" },
		];
		expect(regressions(previous, current)).toEqual([
			{ testKey: "a", description: "A" },
			{ testKey: "c", description: "C" },
		]);
		expect(regressions(null, current)).toEqual([]);
	});

	it("tells an error from a failed assertion", () => {
		expect(outcomeOf({ pass: true, failureReason: 0, error: null, assertions: [] })).toBe("pass");
		expect(outcomeOf({ pass: false, failureReason: 1, error: "x", assertions: [{}] })).toBe("fail");
		expect(outcomeOf({ pass: false, failureReason: 2, error: "boom", assertions: [] })).toBe("error");
	});
});

describe("cost", () => {
	it("prices calls from the tenant's price table", async () => {
		const priced = await priceUsage("cfg", [{ provider: "openai", model: "gpt-x", inputTokens: 2_000_000, outputTokens: 0, purpose: "target" }], async () => [
			{ modelId: "gpt-x", provider: "openai", input: 1.5, output: 3, cacheRead: 0, cacheWrite: 0 },
		]);
		expect(priced.total).toBeCloseTo(3, 6);
		expect(await priceUsage("cfg", [])).toEqual({ calls: [], total: null });
	});

	it("leaves a call it has no price for unpriced", async () => {
		const priced = await priceUsage("cfg", [{ provider: "openai", model: "unknown-model", inputTokens: 10, outputTokens: 10, purpose: "grader" }], async () => []);
		expect(priced).toEqual({ calls: [expect.objectContaining({ cost: null })], total: null });
	});

	it("describes each model call as a gen_ai span of the agent-tests service", () => {
		const request = usageSpans({ id: "run1", suiteId: "s1", startedAt: new Date(1000), finishedAt: new Date(2000) }, [
			{ provider: "anthropic", model: "claude-x", inputTokens: 10, outputTokens: 5, purpose: "target", cost: 0.25 },
		]);
		const span = request.resourceSpans[0].scopeSpans[0].spans[0];
		const attrs = Object.fromEntries(span.attributes.map((a: any) => [a.key, a.value.stringValue ?? a.value.intValue ?? a.value.doubleValue]));
		expect(attrs).toEqual(
			expect.objectContaining({
				"gen_ai.request.model": "claude-x",
				"gen_ai.usage.input_tokens": "10",
				"gen_ai.usage.output_tokens": "5",
				"gen_ai.usage.cost": 0.25,
				"shield360.agent_test.run_id": "run1",
			})
		);
		expect(request.resourceSpans[0].resource.attributes[0]).toEqual({ key: "service.name", value: { stringValue: "shield360-agent-tests" } });
	});
});

describe("model helpers", () => {
	it("reads promptfoo's grader prompt as chat messages or text", () => {
		expect(graderMessages(JSON.stringify([{ role: "system", content: "grade" }, { role: "user", content: "x" }]))).toEqual([
			{ role: "system", content: "grade" },
			{ role: "user", content: "x" },
		]);
		expect(graderMessages("plain")).toEqual([{ role: "user", content: "plain" }]);
		expect(graderMessages('[{"role":"tool","content":1}]')).toEqual([{ role: "user", content: '[{"role":"tool","content":1}]' }]);
	});

	it("accepts only supported providers and plain names", () => {
		expect(isModelSpec({ provider: "anthropic", model: "claude-sonnet-4", vaultKey: "ANTHROPIC_API_KEY" })).toBe(true);
		expect(isModelSpec({ provider: "python", model: "x", vaultKey: "K" })).toBe(false);
		expect(isModelSpec({ provider: "openai", model: "x y", vaultKey: "K" })).toBe(false);
		expect(isModelSpec({ provider: "openai", model: "x", vaultKey: "../K" })).toBe(false);
	});
});
