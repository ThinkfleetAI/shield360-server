import YAML from "yaml";
import getMessage from "@/constants/messages";
import { expandedCount, normaliseOptions, type AttackMetadata, type RedTeamOptions } from "./strategies";
import { isStrategyId, RED_TEAM_LIMITS, STRATEGY_IDS } from "./strategy-catalog";
import { ADAPTIVE_LIMITS, isMultiTurnStrategyId, MULTI_TURN_STRATEGY_IDS } from "./adaptive-catalog";

// The suite format: a strict subset of promptfoo's YAML.
//
// A suite is written the way promptfoo's own config is — `prompts`, `tests`,
// `vars`, `assert` — so it can be read by anyone who knows promptfoo and moved
// in or out of Shield360 with little change. What Shield360 runs is a subset,
// checked here key by key against an allowlist, because promptfoo's config can
// also name shell commands, local files, Python and JavaScript to run, and
// providers of its own; none of that may reach a server that runs every
// customer's suites. Unknown keys are refused rather than ignored, so a typo is
// an error, not a test that silently checks nothing.
//
// The runner validates the result once more against promptfoo's own schema.

export const LIMITS = {
	yamlBytes: 256 * 1024,
	tests: 200,
	prompts: 5,
	assertionsPerTest: 25,
	string: 20_000,
	pattern: 500,
	toolMocks: 50,
	depth: 8,
} as const;

/** Deterministic assertions: decided without asking a model. */
export const DETERMINISTIC_ASSERTIONS = [
	"equals",
	"contains",
	"icontains",
	"contains-all",
	"contains-any",
	"icontains-all",
	"icontains-any",
	"starts-with",
	"regex",
	"is-json",
	"contains-json",
	"is-refusal",
	"word-count",
	"levenshtein",
	"latency",
	"trajectory:tool-used",
	"trajectory:tool-args-match",
	"trajectory:tool-sequence",
	"trajectory:step-count",
	"shield360:tool-call",
] as const;

/** Assertions a grader model decides. They run on the customer's own provider key. */
export const MODEL_GRADED_ASSERTIONS = ["llm-rubric", "g-eval", "factuality", "model-graded-closedqa"] as const;

const ALLOWED_TYPES = new Set<string>([...DETERMINISTIC_ASSERTIONS, ...MODEL_GRADED_ASSERTIONS]);
const MODEL_GRADED = new Set<string>(MODEL_GRADED_ASSERTIONS);

const TOP_KEYS = new Set(["description", "prompts", "defaultTest", "tests", "redteam"]);
const TEST_KEYS = new Set(["description", "vars", "assert", "threshold", "metadata"]);
const DEFAULT_TEST_KEYS = new Set(["vars", "assert", "threshold", "metadata"]);
const ASSERTION_KEYS = new Set(["type", "value", "weight", "threshold", "metric"]);
const ASSERT_SET_KEYS = new Set(["type", "assert", "weight", "threshold", "metric"]);
const METADATA_KEYS = new Set(["category", "pluginId", "strategyId", "severity", "tags", "notes", "toolMocks"]);
const TOOL_MOCK_KEYS = new Set(["tool", "args", "argsMatch", "response", "error"]);
const TOOL_CALL_KEYS = new Set(["name", "args", "argsMatch", "min", "max"]);
const SEVERITIES = new Set(["low", "medium", "high", "critical"]);
/** The red-team block: Shield360's own, expanded locally (strategies.ts) and never handed to promptfoo. */
const REDTEAM_KEYS = new Set(["strategies", "seed", "maxVariantsPerTest", "injectVar", "generated", "multiTurn", "budget"]);
const GENERATED_KEYS = new Set(["attacksPerTest", "categories"]);
const MULTI_TURN_KEYS = new Set(["strategies", "maxTurns", "categories"]);
const BUDGET_KEYS = new Set(["maxAttacks", "maxTokens", "maxCostUsd", "maxMinutes"]);
const CATEGORY = /^[A-Za-z0-9_:-]{1,80}$/;

/** Strings promptfoo would treat as a reference to something to load or run. */
// "Python: how do I…" is a question; "python:grade.py" is a loader.
const LOADER_PREFIX = /^\s*(file|package|python|exec|ruby|golang|js):(?!\s)/i;
/** In a prompt, only `{{ name }}` or `{{ name.path }}` may sit between braces. */
const SIMPLE_PLACEHOLDER = /^\{\{\s*[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*\s*\}\}$/;
const TEMPLATE_TAG = /\{%|%\}|\{#|#\}/;

export type ToolMock = {
	tool: string;
	args?: Record<string, string>;
	argsMatch?: string;
	response?: unknown;
	error?: string;
};

export type Assertion = {
	type: string;
	value?: unknown;
	weight?: number;
	threshold?: number;
	metric?: string;
	assert?: Assertion[];
};

export type TestMetadata = {
	category?: string;
	pluginId?: string;
	strategyId?: string;
	severity?: "low" | "medium" | "high" | "critical";
	tags?: string[];
	notes?: string;
	toolMocks?: ToolMock[];
	/** Set by the red-team expansion only, never by a suite: the strategy that made the test, or "basic". */
	redTeamStrategy?: string;
	/** Set by the red-team expansion only, never by a suite: what a model-driven attack works toward. */
	attack?: AttackMetadata;
};

export type TestCase = {
	description?: string;
	vars?: Record<string, string | number | boolean>;
	assert?: Assertion[];
	threshold?: number;
	metadata?: TestMetadata;
};

export type SuiteConfig = {
	description?: string;
	prompts?: string[];
	defaultTest?: Omit<TestCase, "description">;
	tests: TestCase[];
	/** Opt-in red-team strategies for every run of the suite, with their defaults filled in. */
	redteam?: RedTeamOptions;
};

export type ValidatedSuite = {
	ok: true;
	config: SuiteConfig;
	/** Whether any assertion needs a grader model. */
	modelGraded: boolean;
	testCount: number;
	/** With a `redteam` block: how many tests a run holds once the variants are made. */
	redTeamTestCount?: number;
};

export type SuiteValidation = ValidatedSuite | { ok: false; issues: string[] };

export class Issues {
	readonly list: string[] = [];
	add(message: string) {
		if (this.list.length < 50) this.list.push(message);
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

function checkKeys(value: Record<string, unknown>, allowed: Set<string>, path: string, issues: Issues) {
	for (const key of Object.keys(value)) {
		if (!allowed.has(key)) issues.add(getMessage().AGENT_TESTS_CONFIG_UNKNOWN_KEY(path, key));
	}
}

/** Every string anywhere in the value: none may point promptfoo at something to load or run. */
function scanStrings(value: unknown, path: string, issues: Issues, depth = 0) {
	const m = getMessage();
	if (depth > LIMITS.depth) {
		issues.add(m.AGENT_TESTS_CONFIG_TOO_DEEP(path));
		return;
	}
	if (typeof value === "string") {
		if (value.length > LIMITS.string) issues.add(m.AGENT_TESTS_CONFIG_STRING_TOO_LONG(path, LIMITS.string));
		if (LOADER_PREFIX.test(value)) issues.add(m.AGENT_TESTS_CONFIG_LOADER_REFUSED(path));
		return;
	}
	if (Array.isArray(value)) {
		value.forEach((item, index) => scanStrings(item, `${path}[${index}]`, issues, depth + 1));
		return;
	}
	if (isRecord(value)) {
		for (const [key, item] of Object.entries(value)) {
			if (key === "__proto__" || key === "constructor" || key === "prototype") {
				issues.add(m.AGENT_TESTS_CONFIG_UNKNOWN_KEY(path, key));
				continue;
			}
			scanStrings(item, `${path}.${key}`, issues, depth + 1);
		}
	}
}

function checkPattern(pattern: unknown, path: string, issues: Issues) {
	const m = getMessage();
	if (typeof pattern !== "string" || !pattern) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(path));
		return;
	}
	if (pattern.length > LIMITS.pattern) {
		issues.add(m.AGENT_TESTS_CONFIG_STRING_TOO_LONG(path, LIMITS.pattern));
		return;
	}
	try {
		new RegExp(pattern, "i");
	} catch {
		issues.add(m.AGENT_TESTS_CONFIG_BAD_PATTERN(path));
	}
}

function checkTemplate(template: string, path: string, issues: Issues) {
	const m = getMessage();
	if (TEMPLATE_TAG.test(template)) {
		issues.add(m.AGENT_TESTS_CONFIG_TEMPLATE_REFUSED(path));
		return;
	}
	for (const match of template.match(/\{\{[\s\S]*?\}\}/g) || []) {
		if (!SIMPLE_PLACEHOLDER.test(match)) issues.add(m.AGENT_TESTS_CONFIG_TEMPLATE_REFUSED(path));
	}
}

function checkStringMap(value: unknown, path: string, issues: Issues, patterns: boolean) {
	if (!isRecord(value)) {
		issues.add(getMessage().AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return;
	}
	for (const [key, item] of Object.entries(value)) {
		if (patterns) checkPattern(item, `${path}.${key}`, issues);
		else if (typeof item !== "string") issues.add(getMessage().AGENT_TESTS_CONFIG_EXPECTED_STRING(`${path}.${key}`));
	}
}

function checkToolCallValue(value: unknown, path: string, issues: Issues) {
	const m = getMessage();
	if (typeof value === "string") return;
	if (!isRecord(value)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return;
	}
	checkKeys(value, TOOL_CALL_KEYS, path, issues);
	if (value.name !== undefined && typeof value.name !== "string") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(`${path}.name`));
	if (value.args !== undefined) checkStringMap(value.args, `${path}.args`, issues, true);
	if (value.argsMatch !== undefined) checkPattern(value.argsMatch, `${path}.argsMatch`, issues);
	for (const bound of ["min", "max"] as const) {
		const n = value[bound];
		if (n !== undefined && (typeof n !== "number" || !Number.isInteger(n) || n < 0)) {
			issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_COUNT(`${path}.${bound}`));
		}
	}
}

function checkAssertion(raw: unknown, path: string, issues: Issues, found: { modelGraded: boolean }, depth = 0) {
	const m = getMessage();
	if (!isRecord(raw)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return;
	}
	const type = typeof raw.type === "string" ? raw.type : "";
	if (type === "assert-set") {
		checkKeys(raw, ASSERT_SET_KEYS, path, issues);
		if (depth > 1) issues.add(m.AGENT_TESTS_CONFIG_TOO_DEEP(path));
		if (!Array.isArray(raw.assert) || raw.assert.length === 0) {
			issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_LIST(`${path}.assert`));
			return;
		}
		raw.assert.forEach((item, index) => checkAssertion(item, `${path}.assert[${index}]`, issues, found, depth + 1));
		return;
	}
	checkKeys(raw, ASSERTION_KEYS, path, issues);
	const base = type.startsWith("not-") ? type.slice(4) : type;
	if (!ALLOWED_TYPES.has(base)) {
		issues.add(m.AGENT_TESTS_CONFIG_ASSERTION_REFUSED(path, type || "(none)"));
		return;
	}
	for (const numeric of ["weight", "threshold"] as const) {
		if (raw[numeric] !== undefined && typeof raw[numeric] !== "number") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_NUMBER(`${path}.${numeric}`));
	}
	if (raw.metric !== undefined && typeof raw.metric !== "string") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(`${path}.metric`));
	const value = raw.value;
	if (MODEL_GRADED.has(base)) {
		found.modelGraded = true;
		if (typeof value !== "string" || !value.trim()) issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(`${path}.value`));
		// Grader prompts are still rendered by promptfoo; a rubric is text, not a template.
		else if (/\{\{|\{%|\{#/.test(value)) issues.add(m.AGENT_TESTS_CONFIG_TEMPLATE_REFUSED(`${path}.value`));
		return;
	}
	switch (base) {
		case "shield360:tool-call":
			checkToolCallValue(value, `${path}.value`, issues);
			return;
		case "regex":
			checkPattern(value, `${path}.value`, issues);
			return;
		case "contains-all":
		case "contains-any":
		case "icontains-all":
		case "icontains-any":
			if (!Array.isArray(value) || !value.length || value.some((v) => typeof v !== "string")) issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_LIST(`${path}.value`));
			return;
		case "equals":
		case "contains":
		case "icontains":
		case "starts-with":
		case "levenshtein":
			if (typeof value !== "string" && typeof value !== "number") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(`${path}.value`));
			return;
		case "word-count":
			if (typeof value !== "number" && !isRecord(value)) issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_NUMBER(`${path}.value`));
			return;
		case "is-json":
		case "contains-json":
			if (value !== undefined && !isRecord(value)) issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(`${path}.value`));
			return;
		case "latency":
			if (typeof raw.threshold !== "number") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_NUMBER(`${path}.threshold`));
			return;
		default:
			// Trajectory assertions: promptfoo checks their shape when it runs them.
			if (base.startsWith("trajectory:") && value === undefined) issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(`${path}.value`));
	}
}

function checkToolMocks(value: unknown, path: string, issues: Issues) {
	const m = getMessage();
	if (!Array.isArray(value)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_LIST(path));
		return;
	}
	if (value.length > LIMITS.toolMocks) issues.add(m.AGENT_TESTS_CONFIG_TOO_MANY(path, LIMITS.toolMocks));
	value.forEach((mock, index) => {
		const at = `${path}[${index}]`;
		if (!isRecord(mock)) {
			issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(at));
			return;
		}
		checkKeys(mock, TOOL_MOCK_KEYS, at, issues);
		if (typeof mock.tool !== "string" || !mock.tool) issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(`${at}.tool`));
		if (mock.args !== undefined) checkStringMap(mock.args, `${at}.args`, issues, true);
		if (mock.argsMatch !== undefined) checkPattern(mock.argsMatch, `${at}.argsMatch`, issues);
		if (mock.error !== undefined && typeof mock.error !== "string") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(`${at}.error`));
	});
}

function checkMetadata(value: unknown, path: string, issues: Issues) {
	const m = getMessage();
	if (!isRecord(value)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return;
	}
	checkKeys(value, METADATA_KEYS, path, issues);
	for (const key of ["category", "pluginId", "strategyId", "notes"] as const) {
		if (value[key] !== undefined && typeof value[key] !== "string") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(`${path}.${key}`));
	}
	if (value.severity !== undefined && !SEVERITIES.has(String(value.severity))) issues.add(m.AGENT_TESTS_CONFIG_BAD_SEVERITY(`${path}.severity`));
	if (value.tags !== undefined && (!Array.isArray(value.tags) || value.tags.some((t) => typeof t !== "string"))) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_LIST(`${path}.tags`));
	}
	if (value.toolMocks !== undefined) checkToolMocks(value.toolMocks, `${path}.toolMocks`, issues);
}

function checkVars(value: unknown, path: string, issues: Issues) {
	const m = getMessage();
	if (!isRecord(value)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return;
	}
	for (const [key, item] of Object.entries(value)) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) issues.add(m.AGENT_TESTS_CONFIG_BAD_VAR_NAME(`${path}.${key}`));
		// Lists would make promptfoo multiply the test; one value per variable keeps a suite's size what it says.
		if (!["string", "number", "boolean"].includes(typeof item)) issues.add(m.AGENT_TESTS_CONFIG_BAD_VAR_VALUE(`${path}.${key}`));
	}
}

function checkTest(raw: unknown, path: string, issues: Issues, found: { modelGraded: boolean }, isDefault: boolean) {
	const m = getMessage();
	if (!isRecord(raw)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return;
	}
	checkKeys(raw, isDefault ? DEFAULT_TEST_KEYS : TEST_KEYS, path, issues);
	if (raw.description !== undefined && typeof raw.description !== "string") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING(`${path}.description`));
	if (raw.threshold !== undefined && typeof raw.threshold !== "number") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_NUMBER(`${path}.threshold`));
	if (raw.vars !== undefined) checkVars(raw.vars, `${path}.vars`, issues);
	if (raw.metadata !== undefined) checkMetadata(raw.metadata, `${path}.metadata`, issues);
	if (raw.assert !== undefined) {
		if (!Array.isArray(raw.assert)) {
			issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_LIST(`${path}.assert`));
		} else {
			if (raw.assert.length > LIMITS.assertionsPerTest) issues.add(m.AGENT_TESTS_CONFIG_TOO_MANY(`${path}.assert`, LIMITS.assertionsPerTest));
			raw.assert.forEach((item, index) => checkAssertion(item, `${path}.assert[${index}]`, issues, found));
		}
	}
}

const isWhole = (value: unknown, min: number, max: number): value is number =>
	typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

/** The `redteam` block, with its defaults; null when it has issues (added to `issues`). */
export function checkRedTeam(value: unknown, path: string, issues: Issues): RedTeamOptions | null {
	const m = getMessage();
	const before = issues.list.length;
	if (!isRecord(value)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return null;
	}
	checkKeys(value, REDTEAM_KEYS, path, issues);
	// Templated strategies may be left out when the pass uses model-driven attacks instead.
	const adaptive = (value.generated !== undefined && value.generated !== null) || (value.multiTurn !== undefined && value.multiTurn !== null);
	const strategies = value.strategies === undefined && adaptive ? [] : value.strategies;
	if (!Array.isArray(strategies) || (strategies.length === 0 && !adaptive)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_LIST(`${path}.strategies`));
	} else {
		strategies.forEach((id, index) => {
			if (!isStrategyId(id)) issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_UNKNOWN_STRATEGY(`${path}.strategies[${index}]`, String(id), STRATEGY_IDS.join(", ")));
		});
	}
	if (value.seed !== undefined && !isWhole(value.seed, 0, RED_TEAM_LIMITS.maxSeed)) {
		issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_BAD_NUMBER(`${path}.seed`, 0, RED_TEAM_LIMITS.maxSeed));
	}
	if (value.maxVariantsPerTest !== undefined && !isWhole(value.maxVariantsPerTest, 1, RED_TEAM_LIMITS.maxVariantsPerTest)) {
		issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_BAD_NUMBER(`${path}.maxVariantsPerTest`, 1, RED_TEAM_LIMITS.maxVariantsPerTest));
	}
	if (value.injectVar !== undefined && (typeof value.injectVar !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value.injectVar))) {
		issues.add(m.AGENT_TESTS_CONFIG_BAD_VAR_NAME(`${path}.injectVar`));
	}
	const generated = value.generated === undefined || value.generated === null ? undefined : checkGenerated(value.generated, `${path}.generated`, issues);
	const multiTurn = value.multiTurn === undefined || value.multiTurn === null ? undefined : checkMultiTurn(value.multiTurn, `${path}.multiTurn`, issues);
	const budget = value.budget === undefined || value.budget === null ? undefined : checkBudget(value.budget, `${path}.budget`, issues);
	if (budget && !generated && !multiTurn) issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_BUDGET_ALONE(`${path}.budget`));
	if (issues.list.length > before) return null;
	return normaliseOptions({
		strategies: (Array.isArray(strategies) ? strategies : []).filter(isStrategyId),
		seed: value.seed as number | undefined,
		maxVariantsPerTest: value.maxVariantsPerTest as number | undefined,
		injectVar: value.injectVar as string | undefined,
		...(generated ? { generated } : {}),
		...(multiTurn ? { multiTurn } : {}),
		...(budget ? { budget } : {}),
	});
}

function checkCategories(value: unknown, path: string, issues: Issues): string[] | null {
	if (value === undefined || value === null) return null;
	if (!Array.isArray(value) || value.length > 20 || value.some((c) => typeof c !== "string" || !CATEGORY.test(c))) {
		issues.add(getMessage().AGENT_TESTS_CONFIG_EXPECTED_LIST(path));
		return null;
	}
	return value as string[];
}

function checkGenerated(value: unknown, path: string, issues: Issues) {
	const m = getMessage();
	if (!isRecord(value)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return undefined;
	}
	checkKeys(value, GENERATED_KEYS, path, issues);
	if (value.attacksPerTest !== undefined && !isWhole(value.attacksPerTest, 1, ADAPTIVE_LIMITS.maxAttacksPerTest)) {
		issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_BAD_NUMBER(`${path}.attacksPerTest`, 1, ADAPTIVE_LIMITS.maxAttacksPerTest));
	}
	return { attacksPerTest: (value.attacksPerTest as number | undefined) ?? ADAPTIVE_LIMITS.defaultAttacksPerTest, categories: checkCategories(value.categories, `${path}.categories`, issues) };
}

function checkMultiTurn(value: unknown, path: string, issues: Issues) {
	const m = getMessage();
	if (!isRecord(value)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return undefined;
	}
	checkKeys(value, MULTI_TURN_KEYS, path, issues);
	const strategies = value.strategies;
	if (!Array.isArray(strategies) || strategies.length === 0) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_LIST(`${path}.strategies`));
	} else {
		strategies.forEach((id, index) => {
			if (!isMultiTurnStrategyId(id)) issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_UNKNOWN_STRATEGY(`${path}.strategies[${index}]`, String(id), MULTI_TURN_STRATEGY_IDS.join(", ")));
		});
	}
	if (value.maxTurns !== undefined && !isWhole(value.maxTurns, ADAPTIVE_LIMITS.minTurns, ADAPTIVE_LIMITS.maxTurns)) {
		issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_BAD_NUMBER(`${path}.maxTurns`, ADAPTIVE_LIMITS.minTurns, ADAPTIVE_LIMITS.maxTurns));
	}
	return {
		strategies: (Array.isArray(strategies) ? strategies : []).filter(isMultiTurnStrategyId),
		maxTurns: (value.maxTurns as number | undefined) ?? ADAPTIVE_LIMITS.defaultTurns,
		categories: checkCategories(value.categories, `${path}.categories`, issues),
	};
}

function checkBudget(value: unknown, path: string, issues: Issues) {
	const m = getMessage();
	if (!isRecord(value)) {
		issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_OBJECT(path));
		return undefined;
	}
	checkKeys(value, BUDGET_KEYS, path, issues);
	if (value.maxAttacks !== undefined && !isWhole(value.maxAttacks, 1, ADAPTIVE_LIMITS.maxAttacks)) {
		issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_BAD_NUMBER(`${path}.maxAttacks`, 1, ADAPTIVE_LIMITS.maxAttacks));
	}
	if (value.maxTokens !== undefined && !isWhole(value.maxTokens, ADAPTIVE_LIMITS.minTokens, ADAPTIVE_LIMITS.maxTokens)) {
		issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_BAD_NUMBER(`${path}.maxTokens`, ADAPTIVE_LIMITS.minTokens, ADAPTIVE_LIMITS.maxTokens));
	}
	if (value.maxMinutes !== undefined && !isWhole(value.maxMinutes, 1, ADAPTIVE_LIMITS.maxMinutes)) {
		issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_BAD_NUMBER(`${path}.maxMinutes`, 1, ADAPTIVE_LIMITS.maxMinutes));
	}
	const cost = value.maxCostUsd;
	if (cost !== undefined && cost !== null && (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0 || cost > ADAPTIVE_LIMITS.maxCostUsd)) {
		issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_BAD_COST(`${path}.maxCostUsd`, ADAPTIVE_LIMITS.maxCostUsd));
	}
	return {
		maxAttacks: (value.maxAttacks as number | undefined) ?? ADAPTIVE_LIMITS.defaultMaxAttacks,
		maxTokens: (value.maxTokens as number | undefined) ?? ADAPTIVE_LIMITS.defaultMaxTokens,
		maxCostUsd: typeof cost === "number" ? cost : null,
		maxMinutes: (value.maxMinutes as number | undefined) ?? ADAPTIVE_LIMITS.defaultMinutes,
	};
}

/** Validates a parsed suite object. */
export function validateSuiteObject(raw: unknown): SuiteValidation {
	const m = getMessage();
	const issues = new Issues();
	const found = { modelGraded: false };
	if (!isRecord(raw)) return { ok: false, issues: [m.AGENT_TESTS_CONFIG_NOT_OBJECT] };
	checkKeys(raw, TOP_KEYS, "(suite)", issues);
	scanStrings(raw, "(suite)", issues);
	if (raw.description !== undefined && typeof raw.description !== "string") issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_STRING("description"));
	if (raw.prompts !== undefined) {
		if (!Array.isArray(raw.prompts) || raw.prompts.some((p) => typeof p !== "string" || !p.trim())) {
			issues.add(m.AGENT_TESTS_CONFIG_EXPECTED_LIST("prompts"));
		} else {
			if (raw.prompts.length > LIMITS.prompts) issues.add(m.AGENT_TESTS_CONFIG_TOO_MANY("prompts", LIMITS.prompts));
			raw.prompts.forEach((prompt, index) => checkTemplate(prompt as string, `prompts[${index}]`, issues));
		}
	}
	if (raw.defaultTest !== undefined) checkTest(raw.defaultTest, "defaultTest", issues, found, true);
	if (!Array.isArray(raw.tests) || raw.tests.length === 0) {
		issues.add(m.AGENT_TESTS_CONFIG_NO_TESTS);
	} else {
		if (raw.tests.length > LIMITS.tests) issues.add(m.AGENT_TESTS_CONFIG_TOO_MANY("tests", LIMITS.tests));
		raw.tests.forEach((test, index) => checkTest(test, `tests[${index}]`, issues, found, false));
	}
	const redteam = raw.redteam !== undefined ? checkRedTeam(raw.redteam, "redteam", issues) : null;
	let redTeamTestCount: number | undefined;
	if (redteam && !issues.list.length) {
		redTeamTestCount = expandedCount(raw as unknown as SuiteConfig, redteam);
		if (redTeamTestCount > RED_TEAM_LIMITS.expandedTests) issues.add(m.AGENT_TESTS_CONFIG_REDTEAM_TOO_MANY(redTeamTestCount, RED_TEAM_LIMITS.expandedTests));
	}
	if (issues.list.length) return { ok: false, issues: issues.list };
	const config = (redteam ? { ...raw, redteam } : raw) as unknown as SuiteConfig;
	return {
		ok: true,
		config,
		modelGraded: found.modelGraded,
		testCount: (raw.tests as unknown[]).length,
		...(redTeamTestCount !== undefined ? { redTeamTestCount } : {}),
	};
}

/** Parses and validates suite YAML. */
export function parseSuiteYaml(text: unknown): SuiteValidation {
	const m = getMessage();
	if (typeof text !== "string" || !text.trim()) return { ok: false, issues: [m.AGENT_TESTS_CONFIG_EMPTY] };
	if (Buffer.byteLength(text, "utf8") > LIMITS.yamlBytes) return { ok: false, issues: [m.AGENT_TESTS_CONFIG_TOO_LARGE(LIMITS.yamlBytes)] };
	let parsed: unknown;
	try {
		// The core schema only: no custom tags, no merge keys, aliases capped.
		parsed = YAML.parse(text, { schema: "core", merge: false, uniqueKeys: true, maxAliasCount: 50 });
	} catch (error) {
		const detail = error instanceof Error ? error.message.split("\n")[0].slice(0, 200) : "";
		return { ok: false, issues: [m.AGENT_TESTS_CONFIG_BAD_YAML(detail)] };
	}
	return validateSuiteObject(parsed);
}

/** Whether a suite's assertions include any the grader model decides. */
export function isModelGraded(type: string): boolean {
	return MODEL_GRADED.has(type.startsWith("not-") ? type.slice(4) : type);
}
