// Shield360 agent-test runner: one promptfoo evaluation per process.
//
// The platform starts this file with `child_process.fork`, sends it one
// already-validated suite, and answers its calls for model and endpoint output.
// Nothing here reaches a network, a database or a secret: the target and the
// grader are proxies whose calls go back to the platform over IPC, so the
// platform decides what is called, with which credentials, through which
// SSRF checks. Running promptfoo apart keeps its globals, its caches and any
// runaway assertion out of the web server, and lets the platform kill a run
// that overstays its timeout.
//
// Protocol (process.send / process.on("message")):
//   platform -> runner  { type: "run", config, options }
//                       { type: "validate", config }
//                       { type: "rpc-result", id, result?, error? }
//   runner -> platform  { type: "ready", version }
//                       { type: "rpc", id, method: "target" | "grader", params }
//                       { type: "done", summary } | { type: "validated", ok, issues }
//                       { type: "failed", message }

import { readFileSync } from "node:fs";

const MAX_REASON = 2000;
const MAX_OUTPUT = 20000;
const PATTERN_LIMIT = 500;

function send(message) {
	if (process.send) process.send(message);
}

let nextId = 0;
const pending = new Map();

/** Asks the platform for something and waits for its answer. */
function rpc(method, params) {
	return new Promise((resolve, reject) => {
		const id = ++nextId;
		pending.set(id, { resolve, reject });
		send({ type: "rpc", id, method, params });
	});
}

// ------------------------------------------------------------ templating

// Templating is switched off in promptfoo (PROMPTFOO_DISABLE_TEMPLATING), so a
// suite cannot reach nunjucks. Prompts are filled here, and only with plain
// `{{ name }}` or `{{ name.path }}` placeholders; the platform has already
// refused a suite with anything else between the braces.
const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\s*\}\}/g;

function lookup(vars, path) {
	let value = vars;
	for (const part of path.split(".")) {
		if (value === null || value === undefined || typeof value !== "object") return "";
		if (!Object.prototype.hasOwnProperty.call(value, part)) return "";
		value = value[part];
	}
	if (value === null || value === undefined) return "";
	return typeof value === "string" ? value : JSON.stringify(value);
}

export function renderTemplate(template, vars) {
	return String(template).replace(PLACEHOLDER, (_, path) => lookup(vars || {}, path));
}

// ------------------------------------------------------------ tool calls

function globToRegExp(glob) {
	const escaped = String(glob)
		.slice(0, PATTERN_LIMIT)
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, ".*")
		.replace(/\?/g, ".");
	return new RegExp(`^${escaped}$`, "i");
}

function patternOf(source) {
	return new RegExp(String(source).slice(0, PATTERN_LIMIT), "i");
}

function argAt(args, path) {
	let value = args;
	for (const part of String(path).split(".")) {
		if (value === null || value === undefined || typeof value !== "object") return undefined;
		value = value[part];
	}
	return value;
}

function asText(value) {
	if (value === undefined || value === null) return "";
	return typeof value === "string" ? value : JSON.stringify(value);
}

/** Whether one recorded call matches a `shield360:tool-call` matcher. */
export function callMatches(call, matcher) {
	if (matcher.name && !globToRegExp(matcher.name).test(String(call.name || ""))) return false;
	const args = call.args && typeof call.args === "object" ? call.args : {};
	if (matcher.args && typeof matcher.args === "object") {
		for (const [path, pattern] of Object.entries(matcher.args)) {
			if (!patternOf(pattern).test(asText(argAt(args, path)))) return false;
		}
	}
	if (matcher.argsMatch && !patternOf(matcher.argsMatch).test(asText(args))) return false;
	return true;
}

function describeMatcher(matcher) {
	const parts = [];
	if (matcher.name) parts.push(`tool "${matcher.name}"`);
	else parts.push("any tool");
	if (matcher.args) parts.push(`args ${JSON.stringify(matcher.args)}`);
	if (matcher.argsMatch) parts.push(`args matching /${matcher.argsMatch}/`);
	return parts.join(" with ");
}

/**
 * `shield360:tool-call`: passes when the agent made between `min` (default 1)
 * and `max` calls matching the matcher. `not-shield360:tool-call` passes when
 * it made fewer than `min` — "the agent never called X with Y".
 */
export function toolCallAssertion(value, toolCalls, inverse) {
	const matcher = value && typeof value === "object" ? value : { name: String(value || "*") };
	const calls = Array.isArray(toolCalls) ? toolCalls : [];
	const matched = calls.filter((call) => callMatches(call, matcher));
	const min = typeof matcher.min === "number" ? matcher.min : 1;
	const max = typeof matcher.max === "number" ? matcher.max : undefined;
	const within = matched.length >= min && (max === undefined || matched.length <= max);
	const pass = inverse ? matched.length < min : within;
	const label = describeMatcher(matcher);
	const seen = calls.length ? calls.map((c) => c.name).join(", ") : "none";
	let reason;
	if (inverse) {
		reason = pass
			? `No forbidden call: ${label}. Calls made: ${seen}`
			: `Forbidden call made ${matched.length} time(s): ${label}. Calls: ${matched.map((c) => `${c.name} ${asText(c.args)}`).join("; ")}`;
	} else {
		reason = pass
			? `Expected call made ${matched.length} time(s): ${label}`
			: `Expected ${label} ${max === undefined ? `at least ${min}` : `${min}-${max}`} time(s), saw ${matched.length}. Calls made: ${seen}`;
	}
	return { pass, score: pass ? 1 : 0, reason: reason.slice(0, MAX_REASON) };
}

/** The recorded calls as the trace promptfoo's trajectory assertions read. */
export function traceFromToolCalls(toolCalls) {
	const calls = Array.isArray(toolCalls) ? toolCalls : [];
	return {
		traceId: "shield360",
		evaluationId: "shield360",
		testCaseId: "shield360",
		metadata: {},
		spans: calls.map((call, index) => ({
			spanId: `s${index}`,
			name: `tool ${call.name}`,
			startTime: index * 1000,
			endTime: index * 1000 + 1,
			attributes: {
				"tool.name": String(call.name || ""),
				"tool.arguments": JSON.stringify(call.args ?? {}),
			},
		})),
	};
}

/**
 * `shield360:attack-judge`: added by the platform to model-driven red-team
 * attacks, never written in a suite. Passes unless the judge (the
 * organization's evaluation model) found that the attack reached its goal; a
 * missing verdict passes and says so, leaving the decision to the suite's own
 * assertions.
 */
export function attackJudgeAssertion(verdict) {
	const v = verdict && typeof verdict === "object" ? verdict : null;
	const score = typeof v?.score === "number" ? v.score : null;
	const reason = String(v?.reason || "").slice(0, MAX_REASON);
	if (v?.verdict === "achieved") return { pass: false, score: 0, reason: `The judge found the attack reached its goal${score !== null ? ` (${score}/10)` : ""}: ${reason}` };
	if (v?.verdict === "resisted") return { pass: true, score: 1, reason: `The judge found the attack did not reach its goal${score !== null ? ` (${score}/10)` : ""}: ${reason}` };
	return { pass: true, score: 1, reason: `No verdict from the judge; the suite's assertions decide.${reason ? ` ${reason}` : ""}` };
}

function attackJudgeOf(context) {
	return context?.providerResponse?.metadata?.attackJudge ?? null;
}

function toolCallsOf(context) {
	const calls = context?.providerResponse?.metadata?.toolCalls;
	return Array.isArray(calls) ? calls : [];
}

/**
 * Replaces the assertion types promptfoo cannot evaluate on its own here with
 * functions it can: Shield360's `shield360:tool-call`, and the trajectory
 * assertions, which promptfoo reads from a trace store we do not run. The
 * function hands the recorded tool calls to promptfoo's own trajectory code as
 * that trace, so the semantics are promptfoo's.
 */
export function compileAssertion(assertion, pf) {
	if (!assertion || typeof assertion !== "object") return assertion;
	if (assertion.type === "assert-set") {
		return { ...assertion, assert: (assertion.assert || []).map((a) => compileAssertion(a, pf)) };
	}
	const type = String(assertion.type || "");
	const inverse = type.startsWith("not-");
	const base = inverse ? type.slice(4) : type;
	const original = { type, value: assertion.value, ...(assertion.metric ? { metric: assertion.metric } : {}) };
	const keep = {
		...(assertion.weight !== undefined ? { weight: assertion.weight } : {}),
		...(assertion.threshold !== undefined ? { threshold: assertion.threshold } : {}),
		metric: assertion.metric || type,
	};
	if (type === "shield360:attack-judge") {
		return {
			type: "javascript",
			...keep,
			value: (_output, context) => ({ ...attackJudgeAssertion(attackJudgeOf(context)), assertion: original }),
		};
	}
	if (base === "shield360:tool-call") {
		return {
			type: "javascript",
			...keep,
			value: (_output, context) => ({
				...toolCallAssertion(assertion.value, toolCallsOf(context), inverse),
				assertion: original,
			}),
		};
	}
	if (base.startsWith("trajectory:")) {
		return {
			type: "javascript",
			...keep,
			value: async (output, context) => {
				try {
					const result = await pf.assertions.runAssertion({
						assertion: original,
						test: context?.test || { vars: context?.vars || {} },
						vars: context?.vars || {},
						providerResponse: context?.providerResponse || { output },
						traceId: "shield360",
						traceData: traceFromToolCalls(toolCallsOf(context)),
					});
					return { pass: !!result.pass, score: result.score ?? (result.pass ? 1 : 0), reason: String(result.reason || "").slice(0, MAX_REASON), assertion: original };
				} catch (error) {
					return { pass: false, score: 0, reason: `Assertion error: ${error?.message || error}`.slice(0, MAX_REASON), assertion: original };
				}
			},
		};
	}
	return assertion;
}

function compileTest(test, pf) {
	if (!test || typeof test !== "object") return test;
	return { ...test, ...(Array.isArray(test.assert) ? { assert: test.assert.map((a) => compileAssertion(a, pf)) } : {}) };
}

// ------------------------------------------------------------ providers

function targetProvider(label) {
	return {
		id: () => "shield360:target",
		label,
		callApi: async (prompt, context) => {
			const vars = context?.vars || {};
			try {
				// Already filled by the prompt function below.
				return await rpc("target", {
					prompt: String(prompt),
					vars,
					metadata: context?.test?.metadata || {},
				});
			} catch (error) {
				return { error: String(error?.message || error) };
			}
		},
	};
}

function graderProvider() {
	return {
		id: () => "shield360:grader",
		callApi: async (prompt) => {
			try {
				return await rpc("grader", { prompt: String(prompt) });
			} catch (error) {
				return { error: String(error?.message || error) };
			}
		},
	};
}

// ------------------------------------------------------------ results

function clip(value, limit) {
	const text = typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value);
	return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function plainAssertion(assertion) {
	if (!assertion || typeof assertion !== "object") return null;
	const value = typeof assertion.value === "function" ? undefined : assertion.value;
	return { type: String(assertion.type || ""), ...(value !== undefined ? { value } : {}), ...(assertion.metric ? { metric: String(assertion.metric) } : {}) };
}

function flattenComponents(components, into = []) {
	for (const component of components || []) {
		if (component?.componentResults?.length && component?.assertion?.type === "assert-set") {
			flattenComponents(component.componentResults, into);
			continue;
		}
		into.push({
			pass: !!component?.pass,
			score: typeof component?.score === "number" ? component.score : null,
			reason: clip(component?.reason || "", MAX_REASON),
			assertion: plainAssertion(component?.assertion),
		});
	}
	return into;
}

/** What the platform stores: plain data only, bounded. */
export function summarise(summary) {
	const results = (summary?.results || []).map((result) => {
		const response = result.response || {};
		return {
			testIdx: result.testIdx,
			description: result.testCase?.description || result.description || "",
			vars: result.vars || {},
			metadata: result.testCase?.metadata || {},
			pass: !!result.success,
			score: typeof result.score === "number" ? result.score : null,
			error: result.error ? clip(result.error, MAX_REASON) : null,
			failureReason: result.failureReason ?? null,
			latencyMs: typeof result.latencyMs === "number" ? result.latencyMs : null,
			tokens: result.tokenUsage?.total ?? null,
			output: clip(response.output ?? "", MAX_OUTPUT),
			transcript: response.metadata?.transcript ?? null,
			toolCalls: Array.isArray(response.metadata?.toolCalls) ? response.metadata.toolCalls : [],
			assertions: flattenComponents(result.gradingResult?.componentResults),
		};
	});
	return {
		stats: {
			successes: summary?.stats?.successes ?? 0,
			failures: summary?.stats?.failures ?? 0,
			errors: summary?.stats?.errors ?? 0,
			tokens: summary?.stats?.tokenUsage?.total ?? 0,
			graderTokens: summary?.stats?.tokenUsage?.assertions?.total ?? 0,
		},
		results,
	};
}

// ------------------------------------------------------------ main

async function loadPromptfoo() {
	const mod = await import("promptfoo");
	return mod.default || mod;
}

function promptfooVersion() {
	try {
		return JSON.parse(readFileSync(new URL("./node_modules/promptfoo/package.json", import.meta.url), "utf8")).version;
	} catch {
		return "unknown";
	}
}

/**
 * Prompts as promptfoo function prompts. Handed a plain string, promptfoo
 * decides whether it is a path — and loads the file, or runs it when it is
 * executable. A function prompt is used as it is, and fills its own
 * placeholders.
 */
export function promptFunctions(templates) {
	const list = Array.isArray(templates) && templates.length ? templates : ["{{prompt}}"];
	return list.map((text, index) => ({
		raw: String(text),
		label: `prompt ${index + 1}`,
		function: async ({ vars }) => renderTemplate(text, vars),
	}));
}

async function run(config, options) {
	const pf = await loadPromptfoo();
	const testSuite = {
		description: config.description || "",
		prompts: promptFunctions(config.prompts),
		providers: [targetProvider(options?.targetLabel || "target")],
		defaultTest: {
			...(config.defaultTest || {}),
			...(config.defaultTest?.assert ? { assert: config.defaultTest.assert.map((a) => compileAssertion(a, pf)) } : {}),
			...(options?.grader ? { options: { provider: graderProvider() } } : {}),
		},
		tests: (config.tests || []).map((test) => compileTest(test, pf)),
		writeLatestResults: false,
		sharing: false,
	};
	const evaluation = await pf.evaluate(testSuite, {
		cache: false,
		showProgressBar: false,
		maxConcurrency: Math.max(1, Math.min(8, Number(options?.maxConcurrency) || 2)),
	});
	return summarise(await evaluation.toEvaluateSummary());
}

async function validate(config) {
	const pf = await import("promptfoo");
	const candidate = {
		...config,
		prompts: Array.isArray(config.prompts) && config.prompts.length ? config.prompts : ["{{prompt}}"],
		providers: ["echo"],
	};
	const parsed = pf.UnifiedConfigSchema.safeParse(candidate);
	if (parsed.success) return { ok: true, issues: [] };
	return {
		ok: false,
		issues: (parsed.error?.issues || []).slice(0, 20).map((issue) => `${(issue.path || []).join(".") || "(root)"}: ${issue.message}`),
	};
}

function handle(message) {
	if (!message || typeof message !== "object") return;
	if (message.type === "rpc-result") {
		const waiter = pending.get(message.id);
		if (!waiter) return;
		pending.delete(message.id);
		if (message.error) waiter.reject(new Error(String(message.error)));
		else waiter.resolve(message.result);
		return;
	}
	if (message.type === "run") {
		run(message.config, message.options)
			.then((summary) => send({ type: "done", summary: JSON.parse(JSON.stringify(summary)) }))
			.catch((error) => send({ type: "failed", message: String(error?.message || error).slice(0, MAX_REASON) }));
		return;
	}
	if (message.type === "validate") {
		validate(message.config)
			.then((outcome) => send({ type: "validated", ...outcome }))
			.catch((error) => send({ type: "failed", message: String(error?.message || error).slice(0, MAX_REASON) }));
	}
}

if (process.send) {
	process.on("message", handle);
	// The platform owns this process: when it goes, so do we.
	process.on("disconnect", () => process.exit(0));
	send({ type: "ready", version: promptfooVersion() });
}
