import { isRaspAttackType } from "./types";
import { compileRuleExpr } from "./rule-expr";

// SHIELD: runtime protection (RASP) — the plain-language custom rule builder.
// Conditions become an ordinary rule expression (rule-expr.ts), so what is
// saved and enforced is what an expression typed by hand would be. An existing
// rule opens in the builder only when it rebuilds to exactly the same text;
// anything else stays in the expression editor. Pure and client-safe.

export const RULE_BUILDER_FIELDS = ["path", "route", "method", "ip", "header", "query", "attack"] as const;
export type RuleBuilderField = (typeof RULE_BUILDER_FIELDS)[number];

export const RULE_BUILDER_OPS = {
	path: ["starts_with", "not_starts_with", "is", "contains"],
	route: ["is"],
	method: ["one_of"],
	ip: ["in", "not_in"],
	header: ["contains", "is"],
	query: ["contains", "is"],
	attack: ["is"],
} as const;
export type RuleBuilderOp = (typeof RULE_BUILDER_OPS)[RuleBuilderField][number];

export type RuleCondition = { field: RuleBuilderField; op: RuleBuilderOp; value: string; key?: string };

export const blankCondition = (field: RuleBuilderField = "path"): RuleCondition => ({ field, op: RULE_BUILDER_OPS[field][0], value: "", ...(field === "header" || field === "query" ? { key: "" } : {}) });

const quote = (text: string) => JSON.stringify(text);
const needsKey = (field: RuleBuilderField) => field === "header" || field === "query";
const methods = (value: string) => Array.from(new Set(value.split(",").map((v) => v.trim().toUpperCase()).filter(Boolean)));
/** One address is written as its own range: inCidr takes only a range. */
const cidr = (value: string) => {
	const text = value.trim();
	if (text.includes("/")) return text;
	return `${text}/${text.includes(":") ? 128 : 32}`;
};

/** A condition with everything it needs. */
export function isCompleteCondition(c: RuleCondition): boolean {
	if (!c.value.trim()) return false;
	if (c.field === "method") return methods(c.value).length > 0;
	return !needsKey(c.field) || !!c.key?.trim();
}

function clause(c: RuleCondition): string {
	const value = c.value.trim();
	switch (c.field) {
		case "path":
			if (c.op === "is") return `request.path == ${quote(value)}`;
			if (c.op === "contains") return `request.path.contains(${quote(value)})`;
			return `${c.op === "not_starts_with" ? "!" : ""}request.path.startsWith(${quote(value)})`;
		case "route":
			return `request.route == ${quote(value)}`;
		case "method":
			return `request.method in [${methods(value).map(quote).join(", ")}]`;
		case "ip":
			return `${c.op === "not_in" ? "!" : ""}request.ip.inCidr(${quote(cidr(value))})`;
		case "attack":
			return `attack.type == ${quote(value)}`;
		default: {
			const map = `request.${c.field === "header" ? "headers" : "query"}[${quote((c.field === "header" ? c.key?.toLowerCase() : c.key)?.trim() ?? "")}]`;
			return c.op === "is" ? `${map} == ${quote(value)}` : `${map}.contains(${quote(value)})`;
		}
	}
}

/** The expression for the complete conditions, all of which must match; "" when there are none. */
export const buildRuleExpression = (conditions: RuleCondition[]): string => conditions.filter(isCompleteCondition).map(clause).join(" && ");

const STRING = `"(?:[^"\\\\]|\\\\.)*"`;
const unquote = (text: string): string | null => {
	try {
		const value = JSON.parse(text);
		return typeof value === "string" ? value : null;
	} catch {
		return null;
	}
};

/** The expression's top-level `&&` parts, or null when strings do not close. */
function splitClauses(expression: string): string[] | null {
	const parts: string[] = [];
	let start = 0;
	let inString = false;
	for (let i = 0; i < expression.length; i++) {
		const ch = expression[i];
		if (inString) {
			if (ch === "\\") i++;
			else if (ch === '"') inString = false;
		} else if (ch === '"') inString = true;
		else if (ch === "&" && expression[i + 1] === "&") {
			parts.push(expression.slice(start, i));
			start = i + 2;
			i++;
		}
	}
	if (inString) return null;
	parts.push(expression.slice(start));
	return parts.map((p) => p.trim());
}

const PATTERNS: { re: RegExp; read: (m: RegExpMatchArray) => RuleCondition | null }[] = [
	{ re: new RegExp(`^(!?)request\\.path\\.startsWith\\((${STRING})\\)$`), read: (m) => one("path", m[1] ? "not_starts_with" : "starts_with", m[2]) },
	{ re: new RegExp(`^request\\.path == (${STRING})$`), read: (m) => one("path", "is", m[1]) },
	{ re: new RegExp(`^request\\.path\\.contains\\((${STRING})\\)$`), read: (m) => one("path", "contains", m[1]) },
	{ re: new RegExp(`^request\\.route == (${STRING})$`), read: (m) => one("route", "is", m[1]) },
	{ re: new RegExp(`^(!?)request\\.ip\\.inCidr\\((${STRING})\\)$`), read: (m) => one("ip", m[1] ? "not_in" : "in", m[2]) },
	{ re: new RegExp(`^attack\\.type == (${STRING})$`), read: (m) => one("attack", "is", m[1]) },
	{ re: new RegExp(`^request\\.method in \\[(${STRING}(?:, ${STRING})*)\\]$`), read: (m) => {
		const list = m[1].match(new RegExp(STRING, "g"))?.map(unquote) ?? [];
		return list.every((v) => v !== null) ? { field: "method", op: "one_of", value: list.join(", ") } : null;
	} },
	{ re: new RegExp(`^request\\.(headers|query)\\[(${STRING})\\](?:\\.contains\\((${STRING})\\)| == (${STRING}))$`), read: (m) => {
		const key = unquote(m[2]);
		const value = unquote(m[3] ?? m[4]);
		if (key === null || value === null) return null;
		return { field: m[1] === "headers" ? "header" : "query", op: m[3] ? "contains" : "is", key, value };
	} },
];

function one(field: RuleBuilderField, op: RuleBuilderOp, literal: string): RuleCondition | null {
	const value = unquote(literal);
	return value === null ? null : { field, op, value };
}

/** The conditions of an expression the builder can show, or null when only the expression editor can. */
export function parseRuleExpression(expression: string): RuleCondition[] | null {
	const text = expression.trim();
	if (!text) return [];
	const clauses = splitClauses(text);
	if (!clauses) return null;
	const out: RuleCondition[] = [];
	for (const part of clauses) {
		let found: RuleCondition | null = null;
		for (const { re, read } of PATTERNS) {
			const match = part.match(re);
			if (match) {
				found = read(match);
				break;
			}
		}
		if (!found) return null;
		out.push(found);
	}
	return buildRuleExpression(out) === text ? out : null;
}

export type RuleTemplate = { id: string; conditions: RuleCondition[]; action: "block" | "monitor" | "alert" };

/** Starting points: the value to change is left for the person where it is theirs to choose. */
export const RULE_TEMPLATES: RuleTemplate[] = [
	{ id: "lock_admin", action: "block", conditions: [{ field: "path", op: "starts_with", value: "/admin" }, { field: "ip", op: "not_in", value: "" }] },
	{ id: "block_address", action: "block", conditions: [{ field: "ip", op: "in", value: "" }] },
	{ id: "block_scanner", action: "block", conditions: [{ field: "header", op: "contains", key: "user-agent", value: "sqlmap" }] },
	{ id: "record_login", action: "monitor", conditions: [{ field: "path", op: "starts_with", value: "/login" }, { field: "method", op: "one_of", value: "POST" }] },
	{ id: "alert_attack", action: "alert", conditions: [{ field: "attack", op: "is", value: "sql_injection" }] },
];

/** `action`: what the drafted rule does; monitor unless the link asked to block ("Block this" on an attack). */
export type RuleDraftRequest = { route?: string; attack?: string; action?: "block" | "monitor" };

/** The drafted rule's action a link may ask for; anything else is monitor. */
export const ruleDraftAction = (value: unknown): "block" | "monitor" => (value === "block" ? "block" : "monitor");

/** The conditions a "create a rule" link asks for, ignoring what is not valid. */
export function conditionsFromLink(request: RuleDraftRequest): RuleCondition[] {
	const out: RuleCondition[] = [];
	if (request.route && request.route.length <= 256) out.push({ field: "route", op: "is", value: request.route });
	if (request.attack && isRaspAttackType(request.attack)) out.push({ field: "attack", op: "is", value: request.attack });
	return compileRuleExpr(buildRuleExpression(out)).ok ? out : [];
}
