import { fork, type ChildProcess } from "child_process";
import { existsSync, mkdtempSync, rmSync } from "fs";
import os from "os";
import path from "path";
import type { SuiteConfig } from "./config";
import type { ProviderReply } from "./model";

// Starting the promptfoo runner (agent-test-runner/runner.mjs) and answering it.
//
// The runner is a separate Node process with its own pinned promptfoo. It gets
// a minimal environment — no database URL, no platform secrets, no provider
// keys — and a private temporary home, so promptfoo writes nowhere shared.
// Templating is off (no nunjucks), telemetry, update checks, sharing and
// remote generation are off. Whatever it asks of a target or grader comes
// back here as a message and is answered by platform code. A run that
// overstays its timeout is killed.

export const RUNNER_ENV: Record<string, string> = {
	PROMPTFOO_DISABLE_TELEMETRY: "1",
	PROMPTFOO_DISABLE_UPDATE: "1",
	PROMPTFOO_DISABLE_SHARING: "1",
	PROMPTFOO_DISABLE_TEMPLATING: "true",
	PROMPTFOO_DISABLE_TEMPLATE_ENV_VARS: "true",
	PROMPTFOO_DISABLE_REMOTE_GENERATION: "true",
	PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION: "true",
	PROMPTFOO_DISABLE_ERROR_LOG: "true",
	PROMPTFOO_DISABLE_DEBUG_LOG: "true",
	PROMPTFOO_CACHE_ENABLED: "false",
	PROMPTFOO_SELF_HOSTED: "1",
	NODE_ENV: "production",
};

export type RunnerSummary = {
	stats: { successes: number; failures: number; errors: number; tokens: number; graderTokens: number };
	results: RunnerResult[];
};

export type RunnerAssertion = {
	pass: boolean;
	score: number | null;
	reason: string;
	assertion: { type: string; value?: unknown; metric?: string } | null;
};

export type RunnerResult = {
	testIdx: number;
	description: string;
	vars: Record<string, unknown>;
	metadata: Record<string, unknown>;
	pass: boolean;
	score: number | null;
	error: string | null;
	failureReason: number | null;
	latencyMs: number | null;
	tokens: number | null;
	output: string;
	transcript: unknown;
	toolCalls: { name: string; args: unknown }[];
	assertions: RunnerAssertion[];
};

export type RunnerHandlers = {
	target: (params: { prompt: string; vars: Record<string, unknown>; metadata: Record<string, unknown> }) => Promise<ProviderReply>;
	grader?: (params: { prompt: string }) => Promise<ProviderReply>;
	/** Masks an error message before it goes back to the runner and into a result. */
	redact?: (text: string) => string;
};

export type RunOptions = {
	timeoutMs: number;
	/** How long one target or grader call may take. */
	callTimeoutMs?: number;
	maxConcurrency?: number;
	targetLabel?: string;
	signal?: AbortSignal;
};

export class RunnerUnavailableError extends Error {
	constructor(message = "The agent test runner is not installed.") {
		super(message);
		this.name = "RunnerUnavailableError";
	}
}

export class RunnerTimeoutError extends Error {
	constructor() {
		super("The run took longer than its time limit and was stopped.");
		this.name = "RunnerTimeoutError";
	}
}

/**
 * Everything the runner process sees of the environment: a PATH, a private
 * home, and promptfoo's switches. Nothing of the platform's own.
 */
export function runnerEnvironment(home: string): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH || "/usr/bin:/bin",
		HOME: home,
		TMPDIR: home,
		PROMPTFOO_CONFIG_DIR: path.join(home, ".promptfoo"),
		...RUNNER_ENV,
		NODE_ENV: "production",
	};
}

export function runnerDir(): string {
	return process.env.AGENT_TEST_RUNNER_DIR || path.join(process.cwd(), "agent-test-runner");
}

export function runnerAvailable(dir = runnerDir()): boolean {
	return existsSync(path.join(dir, "runner.mjs")) && existsSync(path.join(dir, "node_modules", "promptfoo", "package.json"));
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		promise,
		new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error(message)), ms);
			// A call that never answers must not keep the process alive after its run has ended.
			timer.unref?.();
		}),
	]).finally(() => clearTimeout(timer));
}

type Session<T> = {
	child: ChildProcess;
	result: Promise<T>;
};

function start<T>(
	first: Record<string, unknown>,
	onMessage: (message: any, child: ChildProcess, settle: { resolve: (v: T) => void; reject: (e: Error) => void }) => void,
	timeoutMs: number,
	signal?: AbortSignal
): Session<T> {
	const dir = runnerDir();
	if (!runnerAvailable(dir)) throw new RunnerUnavailableError();
	const home = mkdtempSync(path.join(os.tmpdir(), "shield360-agent-test-"));
	const child = fork(path.join(dir, "runner.mjs"), [], {
		cwd: dir,
		env: runnerEnvironment(home),
		execArgv: ["--max-old-space-size=1024"],
		stdio: ["ignore", "ignore", "pipe", "ipc"],
		serialization: "json",
	});
	let stderr = "";
	child.stderr?.on("data", (chunk: Buffer) => {
		stderr = (stderr + chunk.toString("utf8")).slice(-2000);
	});
	const result = new Promise<T>((resolve, reject) => {
		let done = false;
		const finish = (fn: () => void) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
			rmSync(home, { recursive: true, force: true });
			fn();
		};
		const settle = {
			resolve: (value: T) => finish(() => resolve(value)),
			reject: (error: Error) => finish(() => reject(error)),
		};
		const timer = setTimeout(() => settle.reject(new RunnerTimeoutError()), timeoutMs);
		const onAbort = () => settle.reject(new RunnerTimeoutError());
		signal?.addEventListener("abort", onAbort);
		child.on("message", (message: any) => {
			if (message?.type === "ready") {
				child.send(first);
				return;
			}
			if (message?.type === "failed") {
				settle.reject(new Error(String(message.message || "The runner failed.")));
				return;
			}
			onMessage(message, child, settle);
		});
		child.on("error", (error) => settle.reject(error));
		child.on("exit", (code) => {
			settle.reject(new Error(`The runner exited unexpectedly (${code ?? "signal"}).${stderr ? ` ${stderr.split("\n").filter(Boolean).slice(-1)[0] || ""}` : ""}`));
		});
	});
	return { child, result };
}

/** Runs one validated suite. */
export function runInRunner(config: SuiteConfig, handlers: RunnerHandlers, options: RunOptions): Promise<{ summary: RunnerSummary; version: string }> {
	let version = "unknown";
	const callTimeout = options.callTimeoutMs ?? 180_000;
	const redact = handlers.redact || ((text: string) => text);
	const session = start<RunnerSummary>(
		{
			type: "run",
			config,
			options: { grader: !!handlers.grader, maxConcurrency: options.maxConcurrency ?? 2, targetLabel: options.targetLabel },
		},
		(message, child, settle) => {
			if (message?.type === "done") {
				settle.resolve(message.summary as RunnerSummary);
				return;
			}
			if (message?.type !== "rpc") return;
			const { id, method, params } = message;
			const handler = method === "target" ? handlers.target : method === "grader" ? handlers.grader : undefined;
			const answer = handler
				? withTimeout(Promise.resolve().then(() => handler(params)), callTimeout, "The call timed out.")
				: Promise.reject(new Error("No grader model is configured for model-graded assertions."));
			answer.then(
				(result) => {
					if (child.connected) child.send({ type: "rpc-result", id, result });
				},
				(error: unknown) => {
					const text = redact(error instanceof Error ? error.message : String(error)).slice(0, 1000);
					if (child.connected) child.send({ type: "rpc-result", id, error: text || "The call failed." });
				}
			);
		},
		options.timeoutMs,
		options.signal
	);
	session.child.once("message", (message: any) => {
		if (message?.type === "ready" && typeof message.version === "string") version = message.version;
	});
	return session.result.then((summary) => ({ summary, version }));
}

/** promptfoo's own schema check of a suite, or null when the runner is not installed here. */
export async function validateInRunner(config: SuiteConfig, timeoutMs = 20_000): Promise<{ ok: boolean; issues: string[] } | null> {
	if (!runnerAvailable()) return null;
	// The red-team block is Shield360's own, expanded before a run (strategies.ts); promptfoo's schema does not know it.
	const { redteam: _redteam, ...promptfooConfig } = config;
	const session = start<{ ok: boolean; issues: string[] }>(
		{ type: "validate", config: promptfooConfig },
		(message, _child, settle) => {
			if (message?.type === "validated") settle.resolve({ ok: !!message.ok, issues: Array.isArray(message.issues) ? message.issues : [] });
		},
		timeoutMs
	);
	return session.result;
}
