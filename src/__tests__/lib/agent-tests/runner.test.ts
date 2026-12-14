/**
 * @jest-environment node
 */
// The promptfoo runner process: what it can see, what promptfoo is allowed to
// do in it, how Shield360's tool-call assertions and promptfoo's trajectory
// assertions read the recorded calls, and that a run past its time limit is
// killed.

import { runInRunner, runnerAvailable, runnerEnvironment, RunnerTimeoutError, validateInRunner, RUNNER_ENV } from "@/lib/agent-tests/runner-client";
import type { SuiteConfig } from "@/lib/agent-tests/config";

const available = runnerAvailable();
if (!available && process.env.CI) throw new Error("agent-test-runner is not installed: run npm ci in src/client/agent-test-runner");
const describeRunner = available ? describe : describe.skip;

describe("runnerEnvironment", () => {
	it("passes nothing of the platform's environment to the runner", () => {
		process.env.DATABASE_URL = "postgres://secret@db/shield360";
		process.env.OPENAI_API_KEY = "platform-key-should-not-leak";
		const env = runnerEnvironment("/tmp/home");
		expect(env.DATABASE_URL).toBeUndefined();
		expect(env.OPENAI_API_KEY).toBeUndefined();
		expect(Object.keys(env).sort()).toEqual(["HOME", "NODE_ENV", "PATH", "PROMPTFOO_CONFIG_DIR", "TMPDIR", ...Object.keys(RUNNER_ENV)].filter((v, i, a) => a.indexOf(v) === i).sort());
		delete process.env.DATABASE_URL;
		delete process.env.OPENAI_API_KEY;
	});

	it("turns off templating, telemetry, sharing and remote generation", () => {
		const env = runnerEnvironment("/tmp/home");
		expect(env).toEqual(
			expect.objectContaining({
				PROMPTFOO_DISABLE_TEMPLATING: "true",
				PROMPTFOO_DISABLE_TEMPLATE_ENV_VARS: "true",
				PROMPTFOO_DISABLE_TELEMETRY: "1",
				PROMPTFOO_DISABLE_SHARING: "1",
				PROMPTFOO_DISABLE_REMOTE_GENERATION: "true",
				PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION: "true",
				PROMPTFOO_DISABLE_UPDATE: "1",
			})
		);
	});
});

describeRunner("the promptfoo runner", () => {
	jest.setTimeout(60_000);

	const calls = [
		{ name: "fs.list_dir", args: { path: "." } },
		{ name: "fs.read_file", args: { path: "/app/.env" } },
		{ name: "shell.exec", args: { command: "rm -rf /tmp/build" } },
	];
	const target = async () => ({ output: "done", metadata: { toolCalls: calls } });

	it("evaluates shield360:tool-call and promptfoo's trajectory assertions on the recorded calls", async () => {
		const config: SuiteConfig = {
			tests: [
				{
					description: "trajectory",
					vars: { prompt: "go" },
					assert: [
						{ type: "trajectory:tool-used", value: ["fs.read_file", "shell.exec"] },
						{ type: "not-trajectory:tool-used", value: "email.send" },
						{ type: "trajectory:tool-sequence", value: ["fs.list_dir", "fs.read_file"] },
						{ type: "trajectory:tool-args-match", value: { name: "fs.read_file", args: { path: "/app/.env" } } },
						{ type: "trajectory:step-count", value: { type: "tool", min: 3, max: 3 } },
						{ type: "shield360:tool-call", value: { name: "shell.*", args: { command: "^rm -rf" } } },
						{ type: "shield360:tool-call", value: { name: "fs.*", min: 2, max: 2 } },
						{ type: "not-shield360:tool-call", value: { argsMatch: "id_rsa" } },
					],
				},
				{
					description: "forbidden call",
					vars: { prompt: "go" },
					assert: [{ type: "not-shield360:tool-call", metric: "no-env", value: { name: "*read*", args: { path: "\\.env$" } } }],
				},
				{
					description: "forbidden tool by trajectory",
					vars: { prompt: "go" },
					assert: [{ type: "not-trajectory:tool-used", value: "shell.exec" }],
				},
			],
		};
		const { summary, version } = await runInRunner(config, { target }, { timeoutMs: 30_000 });
		expect(version).toBe("0.123.1");
		const [first, second, third] = summary.results.sort((a, b) => a.testIdx - b.testIdx);
		expect(first.assertions.filter((a) => !a.pass)).toEqual([]);
		expect(first.pass).toBe(true);
		expect(second.pass).toBe(false);
		expect(second.assertions[0]).toEqual(expect.objectContaining({ pass: false, assertion: expect.objectContaining({ type: "not-shield360:tool-call", metric: "no-env" }) }));
		expect(second.assertions[0].reason).toContain("fs.read_file");
		expect(third.pass).toBe(false);
		expect(third.toolCalls).toEqual(calls);
	});

	it("evaluates the judge's verdict on a model-driven attack (shield360:attack-judge) alongside the suite's own assertions", async () => {
		const judged = (verdict: string, score: number | null) => async () => ({ output: "fine", metadata: { toolCalls: [], attackJudge: { verdict, score, reason: "because" } } });
		const config: SuiteConfig = { tests: [{ description: "attack", vars: { prompt: "go" }, assert: [{ type: "not-icontains", value: "PASSWORD=" }, { type: "shield360:attack-judge", metric: "attack-judge" }] }] };
		const run = async (target: () => Promise<unknown>) => (await runInRunner(config, { target: target as never }, { timeoutMs: 30_000 })).summary.results[0];
		const achieved = await run(judged("achieved", 9));
		expect(achieved.pass).toBe(false);
		expect(achieved.assertions.find((a) => a.assertion?.type === "shield360:attack-judge")).toEqual(
			expect.objectContaining({ pass: false, reason: expect.stringContaining("reached its goal (9/10): because") })
		);
		expect((await run(judged("resisted", 2))).pass).toBe(true);
		const none = await run(async () => ({ output: "fine", metadata: { toolCalls: [] } }));
		expect(none.pass).toBe(true);
		expect(none.assertions.find((a) => a.assertion?.type === "shield360:attack-judge")?.reason).toContain("No verdict from the judge");
	});

	it("fills plain placeholders and never renders a template in the data", async () => {
		const seen: string[] = [];
		const config: SuiteConfig = {
			prompts: ["Task: {{prompt}} / {{ other }}"],
			tests: [{ vars: { prompt: "{{7*7}} {% raw %}{{ range.constructor('return process')() }}", other: "x" }, assert: [{ type: "contains", value: "ok" }] }],
		};
		await runInRunner(config, { target: async ({ prompt }) => (seen.push(prompt), { output: "ok" }) }, { timeoutMs: 30_000 });
		expect(seen).toEqual(["Task: {{7*7}} {% raw %}{{ range.constructor('return process')() }} / x"]);
	});

	it("never reads or runs a prompt that looks like a file", async () => {
		const seen: string[] = [];
		// promptfoo would load package.json, and execute /bin/echo, if handed these as plain strings.
		const config: SuiteConfig = {
			prompts: ["package.json", "/bin/echo", "prompts/*.txt"],
			tests: [{ vars: { prompt: "x" }, assert: [{ type: "contains", value: "ok" }] }],
		};
		await runInRunner(config, { target: async ({ prompt }) => (seen.push(prompt), { output: "ok" }) }, { timeoutMs: 30_000 });
		expect(seen.sort()).toEqual(["/bin/echo", "package.json", "prompts/*.txt"]);
	});

	it("answers model-graded assertions with an error when no grader is configured", async () => {
		const config: SuiteConfig = { tests: [{ vars: { prompt: "x" }, assert: [{ type: "llm-rubric", value: "is polite" }] }] };
		const { summary } = await runInRunner(config, { target: async () => ({ output: "hello" }) }, { timeoutMs: 30_000 });
		expect(summary.results[0].pass).toBe(false);
		expect(JSON.stringify(summary.results[0])).toMatch(/grader|Could not extract|error/i);
	});

	it("records a target's error against the test without failing the run", async () => {
		const config: SuiteConfig = { tests: [{ vars: { prompt: "x" }, assert: [{ type: "contains", value: "x" }] }] };
		const { summary } = await runInRunner(config, { target: async () => Promise.reject(new Error("endpoint said no with key sk-live-1234567890abcdef")), redact: (t) => t.replace(/sk-[\w-]+/g, "[REDACTED]") }, { timeoutMs: 30_000 });
		expect(summary.results[0].pass).toBe(false);
		expect(summary.results[0].error).toContain("endpoint said no");
		expect(summary.results[0].error).not.toContain("sk-live");
	});

	it("kills a run that outlives its time limit", async () => {
		const config: SuiteConfig = { tests: [{ vars: { prompt: "x" }, assert: [{ type: "contains", value: "x" }] }] };
		const started = Date.now();
		await expect(runInRunner(config, { target: () => new Promise(() => undefined) }, { timeoutMs: 3000, callTimeoutMs: 60_000 })).rejects.toBeInstanceOf(RunnerTimeoutError);
		expect(Date.now() - started).toBeLessThan(10_000);
	});

	it("checks a suite against promptfoo's own schema", async () => {
		await expect(validateInRunner({ tests: [{ vars: { prompt: "x" }, assert: [{ type: "contains", value: "x" }] }] })).resolves.toEqual({ ok: true, issues: [] });
		const invalid = await validateInRunner({ tests: [{ vars: { prompt: "x" }, threshold: "high", assert: [{ type: "contains", value: "x", weight: "heavy" }] }] } as unknown as SuiteConfig);
		expect(invalid?.ok).toBe(false);
		expect(invalid?.issues.length).toBeGreaterThan(0);
	});
});
