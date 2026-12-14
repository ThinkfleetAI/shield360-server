import getMessage from "@/constants/messages";
import { appNameOf } from "@/lib/security/app-identity";
import { compileRuleExpr, evaluateRuleExpr, RULE_FIELDS, utf8Length, type RuleExprErrorCode, type RuleInput, type RuleSubject } from "./rule-expr";

// SHIELD: runtime protection (RASP) — custom rules (sdk/rasp/README.md
// "Custom rules"): an environment's own rules that block or alert, written
// in the expression language of rule-expr.ts (a byte-identical copy of the
// TypeScript SDK's) and signed into each app's config. The platform checks
// every rule with the same parser and limits the SDKs use, so a rule saved
// here is one every SDK runs; the SDKs check again and skip what they refuse.
//
// Pure and client-safe: the settings route, the signed config, the alert
// filter and the editor's "test against a sample" all read this file.

export const RASP_CUSTOM_RULE_ACTIONS = ["block", "monitor", "alert"] as const;
export type RaspCustomRuleAction = (typeof RASP_CUSTOM_RULE_ACTIONS)[number];

export const RASP_CUSTOM_RULE_LIMITS = {
	/** Rules per environment (the SDKs keep at most 64 per app). */
	rules: 64,
	name: 120,
	apps: 32,
	/**
	 * UTF-8 bytes of the whole list as JSON. Keeps every app's signed config
	 * far below the 256 KiB token an SDK accepts, whatever else it carries.
	 */
	totalBytes: 64 * 1024,
} as const;

/** Lower-case, so the event rule `custom.<id>` fits the event rule shape (events.ts). */
export const RASP_CUSTOM_RULE_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const RASP_CUSTOM_RULE_PREFIX = "custom.";

/** A rule as the platform stores and signs it. */
export type RaspCustomRule = {
	id: string;
	name: string;
	expression: string;
	action: RaspCustomRuleAction;
	enabled: boolean;
	/** Apps (service.name) the rule applies to; empty = every app. */
	apps: string[];
};

export type CustomRuleProblem = "invalid" | "id" | "name" | "expression" | "action" | "enabled" | "apps";
export type ParsedCustomRule = { ok: true; rule: RaspCustomRule } | { ok: false; reason: CustomRuleProblem; exprError?: { code: RuleExprErrorCode; pos: number } };

const CONTROL = /[\u0000-\u001f\u007f]/;
const isAction = (v: unknown): v is RaspCustomRuleAction => typeof v === "string" && (RASP_CUSTOM_RULE_ACTIONS as readonly string[]).includes(v);

/** One rule, checked; the first problem when it is not valid. */
export function parseCustomRule(raw: unknown): ParsedCustomRule {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "invalid" };
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || !RASP_CUSTOM_RULE_ID.test(r.id)) return { ok: false, reason: "id" };
	const name = typeof r.name === "string" ? r.name.trim() : "";
	if (!name || name.length > RASP_CUSTOM_RULE_LIMITS.name || CONTROL.test(name)) return { ok: false, reason: "name" };
	if (!isAction(r.action)) return { ok: false, reason: "action" };
	const enabled = r.enabled === undefined ? true : r.enabled;
	if (typeof enabled !== "boolean") return { ok: false, reason: "enabled" };
	let apps: string[] = [];
	if (r.apps !== undefined && r.apps !== null) {
		if (!Array.isArray(r.apps) || r.apps.length > RASP_CUSTOM_RULE_LIMITS.apps) return { ok: false, reason: "apps" };
		for (const a of r.apps) {
			const app = appNameOf(a);
			if (!app) return { ok: false, reason: "apps" };
			if (!apps.includes(app)) apps.push(app);
		}
	}
	if (typeof r.expression !== "string") return { ok: false, reason: "expression", exprError: { code: "empty", pos: 0 } };
	const compiled = compileRuleExpr(r.expression);
	if (!compiled.ok) return { ok: false, reason: "expression", exprError: compiled.error };
	return { ok: true, rule: { id: r.id, name, expression: r.expression, action: r.action, enabled, apps } };
}

export type CustomRulesInput =
	| { ok: true; rules: RaspCustomRule[] }
	| { ok: false; index: number; reason: CustomRuleProblem | "not_list" | "too_many" | "too_large" | "duplicate"; exprError?: { code: RuleExprErrorCode; pos: number } };

/**
 * The rules a save asks for, all or nothing: the first invalid rule (by
 * position) is reported so the person can fix it. Ids are unique.
 */
export function parseCustomRulesInput(raw: unknown): CustomRulesInput {
	if (!Array.isArray(raw)) return { ok: false, index: 0, reason: "not_list" };
	if (raw.length > RASP_CUSTOM_RULE_LIMITS.rules) return { ok: false, index: RASP_CUSTOM_RULE_LIMITS.rules, reason: "too_many" };
	const ids = new Set<string>();
	const rules: RaspCustomRule[] = [];
	for (let i = 0; i < raw.length; i++) {
		const parsed = parseCustomRule(raw[i]);
		if (!parsed.ok) return { ok: false, index: i, reason: parsed.reason, exprError: parsed.exprError };
		if (ids.has(parsed.rule.id)) return { ok: false, index: i, reason: "duplicate" };
		ids.add(parsed.rule.id);
		rules.push(parsed.rule);
	}
	if (utf8Length(JSON.stringify(rules)) > RASP_CUSTOM_RULE_LIMITS.totalBytes) return { ok: false, index: 0, reason: "too_large" };
	return { ok: true, rules };
}

/** The message for a refused save: which rule, and what is wrong with it. */
export function customRulesInputMessage(input: Extract<CustomRulesInput, { ok: false }>): string {
	const m = getMessage();
	if (input.reason === "not_list") return m.RASP_RULES_NOT_LIST;
	if (input.reason === "too_many") return m.RASP_RULES_TOO_MANY(RASP_CUSTOM_RULE_LIMITS.rules);
	if (input.reason === "too_large") return m.RASP_RULES_TOO_LARGE(RASP_CUSTOM_RULE_LIMITS.totalBytes);
	if (input.reason === "expression" && input.exprError) return m.RASP_RULE_INVALID(input.index + 1, exprErrorMessage(input.exprError));
	return m.RASP_RULE_INVALID(input.index + 1, m.RASP_RULE_PROBLEMS[input.reason] || input.reason);
}

/** What is wrong with an expression, and where. */
export function exprErrorMessage(error: { code: RuleExprErrorCode; pos: number }): string {
	const m = getMessage();
	return m.RASP_RULE_EXPR_ERROR(m.RASP_RULE_EXPR_ERRORS[error.code] || error.code, error.pos);
}

type Row = { ruleId: string; name: string; expression: string; action: string; enabled: boolean; apps: string[] | null };

/** Stored rows read back, in order: anything a later change made invalid is dropped, never the rest. */
export function storedCustomRules(rows: Row[]): RaspCustomRule[] {
	const out: RaspCustomRule[] = [];
	const ids = new Set<string>();
	let bytes = 2;
	for (const row of rows) {
		const parsed = parseCustomRule({ id: row.ruleId, name: row.name, expression: row.expression, action: row.action, enabled: row.enabled, apps: row.apps || [] });
		if (!parsed.ok || ids.has(parsed.rule.id)) continue;
		if (out.length >= RASP_CUSTOM_RULE_LIMITS.rules) break;
		// Rows written before the size budget existed: keep the leading rules that fit.
		bytes += utf8Length(JSON.stringify(parsed.rule)) + 1;
		if (bytes > RASP_CUSTOM_RULE_LIMITS.totalBytes) break;
		ids.add(parsed.rule.id);
		out.push(parsed.rule);
	}
	return out;
}

/** A rule as the signed config carries it (README "Custom rules: the rule format"). */
export type SignedCustomRule = { id: string; name: string; expression: string; action: RaspCustomRuleAction; enabled: true };

/**
 * The enabled rules that apply to the app, in order, as the signed config
 * sends them. Each config is for one app, so the app scope is applied here
 * and not sent: other apps' names stay out of it, and so does their size.
 */
export function signedCustomRules(rules: RaspCustomRule[], app: string): SignedCustomRule[] {
	return rules
		.filter((r) => r.enabled && (!r.apps.length || r.apps.includes(app)))
		.map((r) => ({ id: r.id, name: r.name, expression: r.expression, action: r.action, enabled: true as const }));
}

/** A rule id made from a name, unique among `taken` (the editor's default). */
export function customRuleIdFor(name: string, taken: string[]): string {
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

export type SampleResult =
	| { ok: true; matched: boolean; phase: "request" | "finding"; inputKey?: string }
	| { ok: false; reason: "expression"; exprError: { code: RuleExprErrorCode; pos: number } }
	| { ok: false; reason: "sample" };

const strMap = (v: unknown, lower: boolean): Record<string, string> => {
	const out: Record<string, string> = {};
	if (!v || typeof v !== "object" || Array.isArray(v)) return out;
	for (const [k, value] of Object.entries(v as Record<string, unknown>)) {
		if (typeof value === "string") out[lower ? k.toLowerCase() : k] = value;
	}
	return out;
};
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);

/**
 * A sample, as a person writes it in the editor, as the language's subject:
 * `{ app, request: { method, path, route, ip, headers, query, body }, inputs:
 * [{ key, value, source }], sink, attack: { type, rule } }`. Header names are
 * lower-cased; an input's source defaults to `request`. Null when the sample
 * is not an object.
 */
export function sampleSubject(sample: unknown, app: string): RuleSubject | null {
	if (!sample || typeof sample !== "object" || Array.isArray(sample)) return null;
	const s = sample as Record<string, unknown>;
	const r = s.request && typeof s.request === "object" && !Array.isArray(s.request) ? (s.request as Record<string, unknown>) : null;
	const inputs: RuleInput[] = Array.isArray(s.inputs)
		? (s.inputs as unknown[])
				.filter((i): i is Record<string, unknown> => !!i && typeof i === "object" && typeof (i as Record<string, unknown>).value === "string")
				.slice(0, 256)
				.map((i) => ({ value: i.value as string, key: typeof i.key === "string" ? i.key : "", source: i.source === "model_output" ? "model_output" : "request" }))
		: [];
	const attack = s.attack && typeof s.attack === "object" && !Array.isArray(s.attack) ? (s.attack as Record<string, unknown>) : null;
	return {
		app: typeof s.app === "string" ? s.app : app,
		request: r
			? {
					method: typeof r.method === "string" ? r.method.toUpperCase() : null,
					path: strOrNull(r.path),
					route: strOrNull(r.route) ?? strOrNull(r.path),
					ip: strOrNull(r.ip),
					headers: strMap(r.headers, true),
					query: strMap(r.query, false),
					body: strMap(r.body, false),
				}
			: null,
		inputs,
		sink: strOrNull(s.sink),
		attack: attack ? { type: strOrNull(attack.type), rule: strOrNull(attack.rule) } : null,
	};
}

/** Tests an expression against a sample, as the SDKs would evaluate it. Never throws. */
export function testCustomRule(expression: string, sample: unknown, app: string): SampleResult {
	const compiled = compileRuleExpr(expression);
	if (!compiled.ok) return { ok: false, reason: "expression", exprError: compiled.error };
	const subject = sampleSubject(sample, app);
	if (!subject) return { ok: false, reason: "sample" };
	const r = evaluateRuleExpr(compiled.expr, subject);
	return { ok: true, matched: r.matched, phase: compiled.expr.phase, ...(r.input?.key ? { inputKey: r.input.key } : {}) };
}

/** The fields an expression may read, for the editor's reference list. */
export const RASP_RULE_FIELD_NAMES = Object.keys(RULE_FIELDS);

/**
 * The rows of an ingest batch that should raise an alert: every row except a
 * custom rule's monitored match, which alerts only when the rule's action is
 * `alert` (a `monitor` rule records quietly). Blocked rows always alert.
 */
export function alertableRaspRows<T extends Record<string, string | number>>(rows: T[], rules: RaspCustomRule[]): T[] {
	const alerting = new Set(rules.filter((r) => r.action === "alert").map((r) => `${RASP_CUSTOM_RULE_PREFIX}${r.id}`));
	return rows.filter((row) => row.attack !== "custom_rule" || row.decision === "blocked" || alerting.has(String(row.rule)));
}

/** Whether a batch holds a monitored custom-rule row (only then are the rules read). */
export function hasMonitoredCustomRule(rows: Record<string, string | number>[]): boolean {
	return rows.some((row) => row.attack === "custom_rule" && row.decision !== "blocked");
}
