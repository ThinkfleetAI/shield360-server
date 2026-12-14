import getMessage from "@/constants/messages";
import { exprErrorMessage } from "@/lib/security/rasp/custom-rules";
import { compileRuleExpr, utf8Length, type RuleExprErrorCode } from "@/lib/security/rasp/rule-expr";

// SHIELD: collector protection — an environment's collector rules and decoy
// credential (canary) settings.
//
// Collector rules are custom rules in the RASP expression language
// (sdk/rasp/README.md "Collector contexts"), judged by the collector's
// coding-agent hooks on tool calls (`agent_tool`) or by the AI proxy on
// requests (`ai_proxy`). Each is checked here with the same parser the
// collector imports (rule-expr.ts is byte-identical to the SDKs'), so a rule
// saved here is one the collector runs.
//
// Decoys are fake credentials the collector plants in each person's home
// directory, opt-in, never over a real file; reading or sending one raises
// canary.triggered. Their values are derived per device when the device
// policy is sent (canary-tokens.ts) and never stored.
//
// Pure and client-safe: the route, the store, the device policy and the
// editor all read this file.

export const COLLECTOR_RULE_CONTEXTS = ["agent_tool", "ai_proxy"] as const;
export type CollectorRuleContext = (typeof COLLECTOR_RULE_CONTEXTS)[number];
export const COLLECTOR_RULE_ACTIONS = ["block", "warn", "alert"] as const;
export type CollectorRuleAction = (typeof COLLECTOR_RULE_ACTIONS)[number];

export const COLLECTOR_RULE_LIMITS = { rules: 64, name: 120, totalBytes: 64 * 1024 } as const;
export const COLLECTOR_RULE_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export type CollectorRule = {
	id: string;
	name: string;
	context: CollectorRuleContext;
	expression: string;
	action: CollectorRuleAction;
	enabled: boolean;
};

export const CANARY_PRESETS = ["aws_credentials", "home_env", "git_credentials"] as const;
export type CanaryPreset = (typeof CANARY_PRESETS)[number];
export const CANARY_LIMITS = { envPaths: 5, pathLength: 200 } as const;
const ENV_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

export type CanarySettings = { enabled: boolean; presets: CanaryPreset[]; envPaths: string[] };
export const DEFAULT_CANARY: CanarySettings = { enabled: false, presets: ["aws_credentials", "home_env"], envPaths: [] };

export type ProtectionSettings = { rules: CollectorRule[]; canary: CanarySettings };

export type CollectorRuleProblem = "invalid" | "id" | "name" | "context" | "expression" | "action" | "enabled";
type ExprError = { code: RuleExprErrorCode; pos: number };
export type ParsedCollectorRule = { ok: true; rule: CollectorRule } | { ok: false; reason: CollectorRuleProblem; exprError?: ExprError };

const CONTROL = /[\u0000-\u001f\u007f]/;
const isContext = (v: unknown): v is CollectorRuleContext => typeof v === "string" && (COLLECTOR_RULE_CONTEXTS as readonly string[]).includes(v);
const isAction = (v: unknown): v is CollectorRuleAction => typeof v === "string" && (COLLECTOR_RULE_ACTIONS as readonly string[]).includes(v);

/** One rule, checked; the first problem when it is not valid. */
export function parseCollectorRule(raw: unknown): ParsedCollectorRule {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "invalid" };
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || !COLLECTOR_RULE_ID.test(r.id)) return { ok: false, reason: "id" };
	const name = typeof r.name === "string" ? r.name.trim() : "";
	if (!name || name.length > COLLECTOR_RULE_LIMITS.name || CONTROL.test(name)) return { ok: false, reason: "name" };
	if (!isContext(r.context)) return { ok: false, reason: "context" };
	if (!isAction(r.action)) return { ok: false, reason: "action" };
	const enabled = r.enabled === undefined ? true : r.enabled;
	if (typeof enabled !== "boolean") return { ok: false, reason: "enabled" };
	if (typeof r.expression !== "string") return { ok: false, reason: "expression", exprError: { code: "empty", pos: 0 } };
	const compiled = compileRuleExpr(r.expression, r.context);
	if (!compiled.ok) return { ok: false, reason: "expression", exprError: compiled.error };
	return { ok: true, rule: { id: r.id, name, context: r.context, expression: r.expression, action: r.action, enabled } };
}

export type CollectorRulesInput =
	| { ok: true; rules: CollectorRule[] }
	| { ok: false; index: number; reason: CollectorRuleProblem | "not_list" | "too_many" | "too_large" | "duplicate"; exprError?: ExprError };

/** The rules a save asks for, all or nothing: the first invalid rule (by position) is reported. */
export function parseCollectorRulesInput(raw: unknown): CollectorRulesInput {
	if (!Array.isArray(raw)) return { ok: false, index: 0, reason: "not_list" };
	if (raw.length > COLLECTOR_RULE_LIMITS.rules) return { ok: false, index: COLLECTOR_RULE_LIMITS.rules, reason: "too_many" };
	const ids = new Set<string>();
	const rules: CollectorRule[] = [];
	for (let i = 0; i < raw.length; i++) {
		const parsed = parseCollectorRule(raw[i]);
		if (!parsed.ok) return { ok: false, index: i, reason: parsed.reason, exprError: parsed.exprError };
		if (ids.has(parsed.rule.id)) return { ok: false, index: i, reason: "duplicate" };
		ids.add(parsed.rule.id);
		rules.push(parsed.rule);
	}
	if (utf8Length(JSON.stringify(rules)) > COLLECTOR_RULE_LIMITS.totalBytes) return { ok: false, index: 0, reason: "too_large" };
	return { ok: true, rules };
}

/** The message for a refused save of rules. */
export function collectorRulesInputMessage(input: Extract<CollectorRulesInput, { ok: false }>): string {
	const m = getMessage();
	if (input.reason === "not_list") return m.COLLECTOR_RULES_NOT_LIST;
	if (input.reason === "too_many") return m.COLLECTOR_RULES_TOO_MANY(COLLECTOR_RULE_LIMITS.rules);
	if (input.reason === "too_large") return m.COLLECTOR_RULES_TOO_LARGE(COLLECTOR_RULE_LIMITS.totalBytes);
	if (input.reason === "expression" && input.exprError) return m.COLLECTOR_RULE_INVALID(input.index + 1, exprErrorMessage(input.exprError));
	return m.COLLECTOR_RULE_INVALID(input.index + 1, m.COLLECTOR_RULE_PROBLEMS[input.reason] || input.reason);
}

export type CanaryProblem = "invalid" | "enabled" | "presets" | "env_paths" | "env_path";
export type CanaryInput = { ok: true; canary: CanarySettings } | { ok: false; reason: CanaryProblem; path?: string };

/** One home-relative .env path: no absolute paths, no `.` or `..` segments. */
export function validEnvPath(p: unknown): p is string {
	if (typeof p !== "string" || !p || p.length > CANARY_LIMITS.pathLength || !ENV_PATH.test(p)) return false;
	if (p.split("/").some((seg) => seg === "." || seg === "..")) return false;
	return p.endsWith(".env");
}

/** The decoy settings a save asks for. Presets keep their canonical order; paths are de-duplicated. */
export function parseCanaryInput(raw: unknown): CanaryInput {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "invalid" };
	const r = raw as Record<string, unknown>;
	if (typeof r.enabled !== "boolean") return { ok: false, reason: "enabled" };
	const presetsRaw = r.presets === undefined ? [] : r.presets;
	if (!Array.isArray(presetsRaw) || presetsRaw.some((p) => typeof p !== "string" || !(CANARY_PRESETS as readonly string[]).includes(p))) return { ok: false, reason: "presets" };
	const pathsRaw = r.envPaths === undefined ? [] : r.envPaths;
	if (!Array.isArray(pathsRaw) || pathsRaw.length > CANARY_LIMITS.envPaths) return { ok: false, reason: "env_paths" };
	const envPaths: string[] = [];
	for (const p of pathsRaw) {
		if (!validEnvPath(p)) return { ok: false, reason: "env_path", path: typeof p === "string" ? p.slice(0, 80) : "" };
		if (!envPaths.includes(p)) envPaths.push(p);
	}
	const presets = CANARY_PRESETS.filter((p) => (presetsRaw as string[]).includes(p));
	return { ok: true, canary: { enabled: r.enabled, presets, envPaths } };
}

/** The message for refused decoy settings. */
export function canaryInputMessage(input: Extract<CanaryInput, { ok: false }>): string {
	const m = getMessage();
	if (input.reason === "env_paths") return m.CANARY_TOO_MANY_PATHS(CANARY_LIMITS.envPaths);
	if (input.reason === "env_path") return m.CANARY_INVALID_PATH(input.path || "");
	return m.CANARY_INVALID;
}

/** Stored rules read back, in order: anything a later change made invalid is dropped, never the rest. */
export function storedCollectorRules(raw: unknown): CollectorRule[] {
	if (!Array.isArray(raw)) return [];
	const out: CollectorRule[] = [];
	const ids = new Set<string>();
	let bytes = 2;
	for (const item of raw) {
		const parsed = parseCollectorRule(item);
		if (!parsed.ok || ids.has(parsed.rule.id)) continue;
		if (out.length >= COLLECTOR_RULE_LIMITS.rules) break;
		bytes += utf8Length(JSON.stringify(parsed.rule)) + 1;
		if (bytes > COLLECTOR_RULE_LIMITS.totalBytes) break;
		ids.add(parsed.rule.id);
		out.push(parsed.rule);
	}
	return out;
}

/** Stored decoy settings read back: anything unreadable falls back to off with the defaults. */
export function storedCanary(enabled: unknown, locations: unknown): CanarySettings {
	const loc = locations && typeof locations === "object" && !Array.isArray(locations) ? (locations as Record<string, unknown>) : {};
	const parsed = parseCanaryInput({ enabled: enabled === true, presets: loc.presets ?? DEFAULT_CANARY.presets, envPaths: loc.envPaths ?? [] });
	return parsed.ok ? parsed.canary : { ...DEFAULT_CANARY, enabled: false };
}

/** A collector rule as the device policy sends it: enabled rules only, without `enabled`. */
export type DeviceCollectorRule = Omit<CollectorRule, "enabled">;

export function deviceCollectorRules(rules: CollectorRule[]): DeviceCollectorRule[] {
	return rules.filter((r) => r.enabled).map(({ id, name, context, expression, action }) => ({ id, name, context, expression, action }));
}

export type CanaryLocationKind = "aws_credentials" | "dotenv" | "git_credentials";
export type CanaryLocation = { kind: CanaryLocationKind; path: string };

/** Where the collector plants decoys, home-relative. */
export function canaryLocations(settings: CanarySettings): CanaryLocation[] {
	const out: CanaryLocation[] = [];
	if (settings.presets.includes("aws_credentials")) out.push({ kind: "aws_credentials", path: ".aws/credentials" });
	if (settings.presets.includes("home_env")) out.push({ kind: "dotenv", path: ".env" });
	if (settings.presets.includes("git_credentials")) out.push({ kind: "git_credentials", path: ".git-credentials" });
	for (const p of settings.envPaths) if (!out.some((l) => l.path === p)) out.push({ kind: "dotenv", path: p });
	return out;
}

/** A rule id made from a name, unique among `taken` (the editor's default). */
export function collectorRuleIdFor(name: string, taken: string[]): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 40) || "rule";
	let id = base;
	for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
	return id;
}
