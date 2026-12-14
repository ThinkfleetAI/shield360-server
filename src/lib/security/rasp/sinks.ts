import defaultSinks from "./default-sinks.json";
import { RASP_LIMITS, RASP_SINK_CHECKS, type RaspSinkCheck, type RaspSinkRule } from "./types";

// SHIELD: runtime protection (RASP) — sink rules (sdk/rasp/README.md "Sink
// rules"): data that points an existing SDK check at a library function the
// SDKs do not hook themselves. The same checks as the SDKs' parsers, so a
// rule the platform accepts is one every SDK applies; the SDKs check again
// on their side and drop anything they do not accept.

/** The built-in rules, a byte-identical copy of the SDKs' rules/default-sinks.json. */
export const DEFAULT_SINKS = defaultSinks as { version: string; sinks: RaspSinkRule[] };

const RULE_ID = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*$/;
const SEGMENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const MODULE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(\/[\w.-]+)*$/i;
const PY_MODULE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const DIALECTS = ["mysql", "postgres", "sqlite", "mssql", "generic"] as const;
const OPS = ["read", "write", "append", "delete", "rename", "list", "open"] as const;
const FORMATS = ["pickle", "marshal", "yaml", "jsonpickle", "node_serialize", "funcster", "binaryformatter", "typename"] as const;
const RUNTIMES = ["node", "python"] as const;
const TITLE_MAX = 200;

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

/** One rule, checked; null when any field is invalid. */
export function parseSinkRule(raw: unknown): RaspSinkRule | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || r.id.length > 59 || !RULE_ID.test(r.id)) return null;
	if (r.title !== undefined && (typeof r.title !== "string" || r.title.length > TITLE_MAX)) return null;
	if (r.runtimes !== undefined && !(Array.isArray(r.runtimes) && r.runtimes.length > 0 && r.runtimes.every((x) => oneOf(RUNTIMES, x)))) return null;
	if (typeof r.module !== "string" || r.module.length > 200 || !(MODULE.test(r.module) || PY_MODULE.test(r.module))) return null;
	if (typeof r.target !== "string") return null;
	const segments = r.target.split(".");
	if (segments.length > 4 || segments.some((s) => !SEGMENT.test(s) || s === "__proto__" || s === "constructor")) return null;
	if (!oneOf(RASP_SINK_CHECKS, r.check)) return null;
	const arg = r.arg === undefined ? 0 : r.arg;
	if (typeof arg !== "number" || !Number.isInteger(arg) || arg < 0 || arg > 16) return null;
	if (r.field !== undefined && (typeof r.field !== "string" || !SEGMENT.test(r.field))) return null;
	if (r.dialect !== undefined && !oneOf(DIALECTS, r.dialect)) return null;
	if (r.op !== undefined && !oneOf(OPS, r.op)) return null;
	if (r.check === "deser" ? !oneOf(FORMATS, r.format) : r.format !== undefined) return null;
	if (r.resolvesExternal !== undefined && typeof r.resolvesExternal !== "boolean") return null;
	const action = r.action === undefined ? "monitor" : r.action;
	if (action !== "monitor" && action !== "block") return null;

	const rule: RaspSinkRule = { id: r.id, module: r.module, target: r.target, check: r.check as RaspSinkCheck, arg, action };
	if (r.title) rule.title = r.title as string;
	if (r.runtimes) rule.runtimes = r.runtimes as RaspSinkRule["runtimes"];
	if (r.field) rule.field = r.field as string;
	if (r.dialect) rule.dialect = r.dialect as RaspSinkRule["dialect"];
	if (r.op) rule.op = r.op as RaspSinkRule["op"];
	if (r.format) rule.format = r.format as RaspSinkRule["format"];
	if (r.resolvesExternal !== undefined) rule.resolvesExternal = r.resolvesExternal as boolean;
	return rule;
}

export type SinkRulesInput = { ok: true; rules: RaspSinkRule[] } | { ok: false; index: number; reason: "invalid" | "duplicate" | "builtin" | "too_many" };

/**
 * An app's own rules, as a settings request sends them. All or nothing:
 * the first invalid rule (by position) is reported, so the person can fix
 * it. Ids must be unique and must not reuse a built-in rule's id, and the
 * app's rules and the built-in ones together stay within the SDKs' limit.
 */
export function parseSinkRulesInput(raw: unknown): SinkRulesInput {
	if (raw === undefined || raw === null) return { ok: true, rules: [] };
	if (!Array.isArray(raw)) return { ok: false, index: 0, reason: "invalid" };
	if (raw.length + DEFAULT_SINKS.sinks.length > RASP_LIMITS.sinkRules) return { ok: false, index: RASP_LIMITS.sinkRules - DEFAULT_SINKS.sinks.length, reason: "too_many" };
	const builtIn = new Set(DEFAULT_SINKS.sinks.map((s) => s.id));
	const ids = new Set<string>();
	const rules: RaspSinkRule[] = [];
	for (let i = 0; i < raw.length; i++) {
		const rule = parseSinkRule(raw[i]);
		if (!rule) return { ok: false, index: i, reason: "invalid" };
		if (builtIn.has(rule.id)) return { ok: false, index: i, reason: "builtin" };
		if (ids.has(rule.id)) return { ok: false, index: i, reason: "duplicate" };
		ids.add(rule.id);
		rules.push(rule);
	}
	return { ok: true, rules };
}

/** Stored rules read back: anything a later change made invalid is dropped, never the rest. */
export function storedSinkRules(raw: unknown): RaspSinkRule[] {
	if (!Array.isArray(raw)) return [];
	const builtIn = new Set(DEFAULT_SINKS.sinks.map((s) => s.id));
	const ids = new Set<string>();
	const out: RaspSinkRule[] = [];
	for (const item of raw) {
		const rule = parseSinkRule(item);
		if (!rule || builtIn.has(rule.id) || ids.has(rule.id)) continue;
		if (out.length + DEFAULT_SINKS.sinks.length >= RASP_LIMITS.sinkRules) break;
		ids.add(rule.id);
		out.push(rule);
	}
	return out;
}

/** What the signed config sends: the built-in rules, then the app's. */
export function signedSinks(appRules: RaspSinkRule[]): RaspSinkRule[] {
	return [...DEFAULT_SINKS.sinks, ...appRules];
}
