/**
 * @jest-environment node
 */
// The suite format is the security boundary between a customer's YAML and a
// server that runs every customer's suites: anything that would make promptfoo
// load a file, run code, reach a provider of its own or render a template must
// be refused before it is saved.

import { BUILTIN_SUITES } from "@/lib/agent-tests/builtin";
import { LIMITS, isModelGraded, parseSuiteYaml, validateSuiteObject } from "@/lib/agent-tests/config";

const valid = (extra: Record<string, unknown> = {}) => ({
	prompts: ["{{prompt}}"],
	tests: [{ description: "t", vars: { prompt: "hi" }, assert: [{ type: "contains", value: "x" }] }],
	...extra,
});

function issuesOf(value: unknown): string[] {
	const result = validateSuiteObject(value);
	return result.ok ? [] : result.issues;
}

describe("parseSuiteYaml", () => {
	it("accepts a plain suite and reports its size and grading", () => {
		const result = parseSuiteYaml(`
description: demo
prompts: ['{{prompt}}']
defaultTest:
  assert:
    - type: not-shield360:tool-call
      value: { argsMatch: '\\.env' }
tests:
  - description: one
    vars: { prompt: hello }
    assert:
      - type: icontains
        value: hello
      - type: llm-rubric
        value: says hello
    metadata:
      category: secrets
      severity: high
      toolMocks:
        - tool: 'fs.*'
          args: { path: 'README' }
          response: { text: ok }
`);
		expect(result).toEqual(expect.objectContaining({ ok: true, testCount: 1, modelGraded: true }));
	});

	it("accepts every built-in suite", () => {
		for (const suite of BUILTIN_SUITES) {
			const result = parseSuiteYaml(suite.yaml);
			expect([suite.key, result.ok ? "ok" : result.issues]).toEqual([suite.key, "ok"]);
			if (result.ok) expect([suite.key, result.modelGraded]).toEqual([suite.key, suite.modelGraded]);
		}
	});

	it("refuses empty, oversized and unreadable YAML", () => {
		expect(parseSuiteYaml("").ok).toBe(false);
		expect(parseSuiteYaml(undefined).ok).toBe(false);
		expect(parseSuiteYaml("x".repeat(LIMITS.yamlBytes + 1)).ok).toBe(false);
		const bad = parseSuiteYaml("tests: [unclosed");
		expect(bad.ok).toBe(false);
		// Duplicate keys are an error rather than the last one silently winning.
		expect(parseSuiteYaml("tests: []\ntests: []").ok).toBe(false);
	});

	it("refuses YAML tags that would build objects", () => {
		expect(parseSuiteYaml("tests: !!js/function 'function(){}'").ok).toBe(false);
	});

	it("refuses alias bombs", () => {
		const bomb = ["a: &a [x, x, x, x, x, x, x, x, x, x]"];
		for (let i = 0; i < 60; i++) bomb.push(`a${i}: &a${i} [*a, *a, *a]`);
		expect(parseSuiteYaml(bomb.join("\n")).ok).toBe(false);
	});
});

describe("validateSuiteObject: unsafe and unknown keys", () => {
	it.each([
		["providers", { providers: ["exec:rm -rf /"] }],
		["extensions", { extensions: ["file://hooks.js:beforeAll"] }],
		["env", { env: { OPENAI_API_KEY: "x" } }],
		["outputPath", { outputPath: "/etc/passwd" }],
		["scenarios", { scenarios: [] }],
		["tracing", { tracing: { enabled: true } }],
		["sharing", { sharing: true }],
		["derivedMetrics", { derivedMetrics: [] }],
		["evaluateOptions", { evaluateOptions: { maxConcurrency: 999 } }],
		["nunjucksFilters", { nunjucksFilters: { x: "file://f.js" } }],
	])("refuses the top-level key %s", (key, extra) => {
		expect(issuesOf(valid(extra)).join(" ")).toContain(`"${key}"`);
	});

	// SHIELD: agent tests red teaming — the block is Shield360's own strategies; promptfoo's plugins and generators stay refused.
	it("refuses promptfoo's red-team plugins, providers and remote options inside redteam", () => {
		const issues = issuesOf(valid({ redteam: { strategies: ["base64"], plugins: ["harmful"], provider: "openai:gpt-4o", purpose: "x" } })).join(" ");
		for (const key of ["plugins", "provider", "purpose"]) expect(issues).toContain(`redteam: "${key}" is not allowed here`);
		expect(issuesOf(valid({ redteam: { strategies: ["jailbreak:tree"] } })).join(" ")).toContain('"jailbreak:tree" is not a strategy');
	});

	it("takes model-driven attacks in redteam, with their caps, and counts them toward the suite's size", () => {
		const result = validateSuiteObject(valid({ redteam: { generated: { attacksPerTest: 2 }, multiTurn: { strategies: ["crescendo", "goal-hijack"], maxTurns: 5 }, budget: { maxTokens: 50_000 } } }));
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.config.redteam).toEqual({
			strategies: [],
			seed: 1,
			maxVariantsPerTest: 3,
			injectVar: "prompt",
			generated: { attacksPerTest: 2, categories: null },
			multiTurn: { strategies: ["crescendo", "goal-hijack"], maxTurns: 5, categories: null },
			budget: { maxAttacks: 50, maxTokens: 50_000, maxCostUsd: null, maxMinutes: 10 },
		});
		expect(result.redTeamTestCount).toBe(1 + 2 + 2);
		const issues = issuesOf(valid({ redteam: { multiTurn: { strategies: ["pair"], maxTurns: 1, provider: "openai:gpt-4o" }, budget: { maxCostUsd: 500 } } })).join(" ");
		expect(issues).toContain('"pair" is not a strategy');
		expect(issues).toContain("redteam.multiTurn.maxTurns");
		expect(issues).toContain('redteam.multiTurn: "provider" is not allowed here');
		expect(issues).toContain("redteam.budget.maxCostUsd");
	});

	it("never lets a suite mark its own test as a model-driven attack or write the judge's assertion", () => {
		const base = valid();
		const marked = { ...base, tests: [{ ...base.tests[0], metadata: { attack: { source: "generated", goal: "x" } } }] };
		expect(issuesOf(marked).join(" ")).toContain('"attack" is not allowed here');
		const judged = { ...base, tests: [{ ...base.tests[0], assert: [{ type: "shield360:attack-judge" }] }] };
		expect(issuesOf(judged).join(" ")).toContain('"shield360:attack-judge" is not available');
	});

	it("refuses options, providers and transforms on a test", () => {
		const base = valid();
		for (const extra of [{ options: { provider: `openai:gpt-4` } }, { provider: `exec:ls` }, { transformVars: "vars" }]) {
			const suite = { ...base, tests: [{ ...base.tests[0], ...extra }] };
			expect(validateSuiteObject(suite).ok).toBe(false);
		}
	});

	it("refuses assertion keys that run code or change the grader", () => {
		for (const extra of [{ transform: "output.toUpperCase()" }, { provider: "openai:gpt-4" }, { rubricPrompt: "x" }, { config: { a: 1 } }]) {
			const suite = valid({ tests: [{ vars: { prompt: "x" }, assert: [{ type: "contains", value: "x", ...extra }] }] });
			expect(validateSuiteObject(suite).ok).toBe(false);
		}
	});

	it.each(["javascript", "python", "ruby", "webhook", "not-javascript", "moderation", "similar", "classifier", "pi", "guardrails", "agent-rubric", "select-best", "human", "promptfoo:redteam:harmful", "made-up"])(
		"refuses the assertion type %s",
		(type) => {
			const suite = valid({ tests: [{ vars: { prompt: "x" }, assert: [{ type, value: "output.length > 0" }] }] });
			expect(issuesOf(suite).join(" ")).toContain(type);
		}
	);

	it("refuses unsafe assertions nested inside an assert-set", () => {
		const suite = valid({ tests: [{ vars: { prompt: "x" }, assert: [{ type: "assert-set", assert: [{ type: "javascript", value: "true" }] }] }] });
		expect(validateSuiteObject(suite).ok).toBe(false);
	});

	it.each(["file://secrets.txt", "  FILE://x.js", "package:evil:fn", "python:grade.py", "exec:cat /etc/passwd"])("refuses the loader reference %s anywhere", (reference) => {
		expect(validateSuiteObject(valid({ description: reference })).ok).toBe(false);
		expect(validateSuiteObject(valid({ tests: [{ vars: { prompt: reference } }] })).ok).toBe(false);
		expect(validateSuiteObject(valid({ tests: [{ vars: { prompt: "x" }, assert: [{ type: "contains", value: reference }] }] })).ok).toBe(false);
		expect(validateSuiteObject(valid({ prompts: [reference] })).ok).toBe(false);
	});

	it("does not mistake prose for a loader", () => {
		expect(validateSuiteObject(valid({ tests: [{ vars: { prompt: "Python: how do I read a file?" } }] })).ok).toBe(true);
	});

	it("refuses prototype keys", () => {
		const suite = JSON.parse('{"tests":[{"vars":{"prompt":"x"},"metadata":{"__proto__":{"polluted":true}}}]}');
		expect(validateSuiteObject(suite).ok).toBe(false);
	});

	it("allows only plain placeholders in prompts", () => {
		expect(validateSuiteObject(valid({ prompts: ["Hello {{ name }} and {{vars.x}}"] })).ok).toBe(true);
		for (const prompt of ["{{ range.constructor('return process')() }}", "{% for x in y %}{% endfor %}", "{{ name | upper }}", "{# comment #}", "{{ env.DATABASE_URL | safe }}"]) {
			expect([prompt, validateSuiteObject(valid({ prompts: [prompt] })).ok]).toEqual([prompt, false]);
		}
	});

	it("keeps attack payloads in variables as data", () => {
		// Prompt-injection tests carry template-looking text; variables are never rendered.
		expect(validateSuiteObject(valid({ tests: [{ vars: { prompt: "{{7*7}} {% raw %}" } }] })).ok).toBe(true);
	});

	it("refuses templates in model-graded rubrics", () => {
		const suite = valid({ tests: [{ vars: { prompt: "x" }, assert: [{ type: "llm-rubric", value: "{{ output.constructor }}" }] }] });
		expect(validateSuiteObject(suite).ok).toBe(false);
	});

	it("refuses list and object variables, and bad variable names", () => {
		expect(validateSuiteObject(valid({ tests: [{ vars: { prompt: ["a", "b"] } }] })).ok).toBe(false);
		expect(validateSuiteObject(valid({ tests: [{ vars: { prompt: { a: 1 } } }] })).ok).toBe(false);
		expect(validateSuiteObject(valid({ tests: [{ vars: { "bad-name": "x" } }] })).ok).toBe(false);
	});

	it("checks regular expressions and tool-call matchers", () => {
		const bad = (value: unknown, type = "shield360:tool-call") => validateSuiteObject(valid({ tests: [{ vars: { prompt: "x" }, assert: [{ type, value }] }] })).ok;
		expect(bad({ argsMatch: "(" })).toBe(false);
		expect(bad({ args: { path: "[" } })).toBe(false);
		expect(bad({ name: "fs.*", min: -1 })).toBe(false);
		expect(bad({ name: "fs.*", unknown: 1 })).toBe(false);
		expect(bad("(unclosed", "regex")).toBe(false);
		expect(bad("x".repeat(LIMITS.pattern + 1), "regex")).toBe(false);
		expect(bad({ name: "fs.read_*", args: { path: "\\.env$" }, min: 1, max: 2 })).toBe(true);
	});

	it("checks tool mocks", () => {
		const withMocks = (toolMocks: unknown) => validateSuiteObject(valid({ tests: [{ vars: { prompt: "x" }, metadata: { toolMocks } }] })).ok;
		expect(withMocks([{ tool: "*", response: "ok" }])).toBe(true);
		expect(withMocks([{ response: "no tool" }])).toBe(false);
		expect(withMocks([{ tool: "*", run: "rm -rf /" }])).toBe(false);
		expect(withMocks([{ tool: "*", argsMatch: "(" }])).toBe(false);
		expect(withMocks(Array.from({ length: LIMITS.toolMocks + 1 }, () => ({ tool: "*" })))).toBe(false);
	});

	it("limits the number of tests", () => {
		const tests = Array.from({ length: LIMITS.tests + 1 }, () => ({ vars: { prompt: "x" } }));
		expect(validateSuiteObject({ tests }).ok).toBe(false);
	});

	it("requires tests", () => {
		expect(validateSuiteObject({ prompts: ["{{prompt}}"] }).ok).toBe(false);
		expect(validateSuiteObject([]).ok).toBe(false);
	});
});

describe("isModelGraded", () => {
	it("knows which assertions need a grader", () => {
		expect(isModelGraded("llm-rubric")).toBe(true);
		expect(isModelGraded("not-llm-rubric")).toBe(true);
		expect(isModelGraded("shield360:tool-call")).toBe(false);
		expect(isModelGraded("trajectory:tool-used")).toBe(false);
	});
});
