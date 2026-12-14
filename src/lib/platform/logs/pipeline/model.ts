import { RE2JS } from "re2js";
import getMessage from "@/constants/messages";
import { expandGrok } from "@/lib/platform/logs/pipeline/grok";

// SHIELD: log pipelines — what a pipeline is, and checking one before it is
// saved or previewed. Pure and client-safe.
//
// A pipeline is an ordered list of processors run on each log line of one
// environment as it arrives, before anything is stored. Every pattern is RE2
// (re2js): matching takes time linear in the input, so a pattern cannot be
// written that backtracks for ever (no lookaround, no backreferences).

export const LOG_PIPELINE_LIMITS = {
	processors: 20,
	conditions: 8,
	mappings: 32,
	patternLength: 512,
	nameLength: 80,
	keyLength: 128,
	valueLength: 512,
	replacementLength: 64,
	prefixLength: 64,
	samples: 50,
	sampleLength: 16_384,
} as const;

export const LOG_PROCESSOR_TYPES = ["parse_json", "parse_regex", "parse_grok", "remap", "drop", "redact", "set_severity"] as const;
export type LogProcessorType = (typeof LOG_PROCESSOR_TYPES)[number];

export const LOG_CONDITION_FIELDS = ["body", "severity", "service", "attribute"] as const;
export type LogConditionField = (typeof LOG_CONDITION_FIELDS)[number];
export const LOG_CONDITION_OPS = ["contains", "equals", "not_equals", "starts_with", "exists", "matches"] as const;
export type LogConditionOp = (typeof LOG_CONDITION_OPS)[number];

export const LOG_SEVERITIES = ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"] as const;
export type LogSeverity = (typeof LOG_SEVERITIES)[number];
/** The OpenTelemetry severity number of each level's first step. */
export const SEVERITY_NUMBERS: Record<LogSeverity, number> = { TRACE: 1, DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17, FATAL: 21 };

/** Built-in redaction patterns, RE2. */
export const LOG_REDACTION_BUILTINS = {
	email: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}",
	ipv4: "\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b",
	payment_card: "\\b(?:\\d[ -]?){12,18}\\d\\b",
	bearer_token: "(?i)bearer\\s+[A-Za-z0-9._~+/=-]{8,}",
	jwt: "\\beyJ[A-Za-z0-9_-]{5,}\\.[A-Za-z0-9_-]{5,}\\.[A-Za-z0-9_-]{5,}",
	uuid: "\\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\\b",
} as const;
export type LogRedactionBuiltin = keyof typeof LOG_REDACTION_BUILTINS;
const BUILTIN_NAMES = Object.keys(LOG_REDACTION_BUILTINS) as LogRedactionBuiltin[];

export type LogCondition = { field: LogConditionField; key?: string; op: LogConditionOp; value?: string };
/** "body" reads the line's text; "attribute" reads the log attribute `sourceKey`. */
export type LogSource = { source: "body" | "attribute"; sourceKey?: string };

type Base = { id: string; name?: string; enabled: boolean; when?: LogCondition[] };
export type LogProcessor = Base &
	(
		| ({ type: "parse_json"; prefix?: string; messageKey?: string } & LogSource)
		| ({ type: "parse_regex"; pattern: string; prefix?: string } & LogSource)
		| ({ type: "parse_grok"; pattern: string; prefix?: string } & LogSource)
		| { type: "remap"; mappings: { from: string; to: string; keep?: boolean }[] }
		| { type: "drop" }
		| { type: "redact"; builtin?: LogRedactionBuiltin; pattern?: string; replacement?: string; target: "body" | "attributes" | "all" }
		| { type: "set_severity"; level?: LogSeverity; fromKey?: string }
	);

export type LogPipelineConfig = { enabled: boolean; processors: LogProcessor[] };

const ID = /^[A-Za-z0-9_-]{1,40}$/;
/** Attribute names: OpenTelemetry style, bounded. */
const KEY = /^[A-Za-z0-9_.:@/-]{1,128}$/;
/** Names Shield360 sets itself; a pipeline may read them but never write them. */
export const RESERVED_PREFIX = "shield360.";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
export const isAttributeKey = (v: unknown): v is string => typeof v === "string" && KEY.test(v);
const isWritableKey = (v: unknown): v is string => isAttributeKey(v) && !v.startsWith(RESERVED_PREFIX);

/** Compiles an RE2 pattern; throws when it is not one. */
export function compileRe2(pattern: string): RE2JS {
	return RE2JS.compile(pattern);
}

function checkPattern(pattern: unknown): string | null {
	const m = getMessage();
	if (typeof pattern !== "string" || !pattern || pattern.length > LOG_PIPELINE_LIMITS.patternLength) return m.LOG_PIPELINE_PATTERN_LENGTH(LOG_PIPELINE_LIMITS.patternLength);
	try {
		compileRe2(pattern);
		return null;
	} catch {
		return m.LOG_PIPELINE_PATTERN_INVALID;
	}
}

function parseSource(raw: Record<string, unknown>): [string | null, LogSource?] {
	const source = raw.source === "attribute" ? "attribute" : raw.source === "body" || raw.source === undefined ? "body" : null;
	if (!source) return [getMessage().LOG_PIPELINE_SOURCE_INVALID];
	if (source === "body") return [null, { source }];
	if (!isAttributeKey(raw.sourceKey)) return [getMessage().LOG_PIPELINE_KEY_INVALID];
	return [null, { source, sourceKey: raw.sourceKey }];
}

function parsePrefix(raw: Record<string, unknown>): [string | null, string?] {
	if (raw.prefix === undefined || raw.prefix === "") return [null, undefined];
	const prefix = str(raw.prefix);
	if (!prefix || prefix.length > LOG_PIPELINE_LIMITS.prefixLength || !isWritableKey(prefix)) return [getMessage().LOG_PIPELINE_KEY_INVALID];
	return [null, prefix];
}

function parseConditions(raw: unknown): [string | null, LogCondition[]?] {
	const m = getMessage();
	if (raw === undefined || raw === null) return [null, undefined];
	if (!Array.isArray(raw) || raw.length > LOG_PIPELINE_LIMITS.conditions) return [m.LOG_PIPELINE_CONDITIONS_INVALID(LOG_PIPELINE_LIMITS.conditions)];
	const out: LogCondition[] = [];
	for (const c of raw) {
		if (!isObj(c)) return [m.LOG_PIPELINE_CONDITIONS_INVALID(LOG_PIPELINE_LIMITS.conditions)];
		const field = c.field as LogConditionField;
		const op = c.op as LogConditionOp;
		if (!LOG_CONDITION_FIELDS.includes(field) || !LOG_CONDITION_OPS.includes(op)) return [m.LOG_PIPELINE_CONDITIONS_INVALID(LOG_PIPELINE_LIMITS.conditions)];
		const condition: LogCondition = { field, op };
		if (field === "attribute") {
			if (!isAttributeKey(c.key)) return [m.LOG_PIPELINE_KEY_INVALID];
			condition.key = c.key;
		}
		if (op !== "exists") {
			const value = str(c.value);
			if (value === undefined || value.length > LOG_PIPELINE_LIMITS.valueLength) return [m.LOG_PIPELINE_VALUE_INVALID(LOG_PIPELINE_LIMITS.valueLength)];
			if (op === "matches") {
				const err = checkPattern(value);
				if (err) return [err];
			}
			condition.value = value;
		}
		out.push(condition);
	}
	return [null, out.length ? out : undefined];
}

function parseProcessor(raw: unknown, seen: Set<string>): [string | null, LogProcessor?] {
	const m = getMessage();
	if (!isObj(raw)) return [m.LOG_PIPELINE_PROCESSOR_INVALID];
	const type = raw.type as LogProcessorType;
	if (!LOG_PROCESSOR_TYPES.includes(type)) return [m.LOG_PIPELINE_PROCESSOR_INVALID];
	const id = str(raw.id);
	if (!id || !ID.test(id)) return [m.LOG_PIPELINE_ID_INVALID];
	if (seen.has(id)) return [m.LOG_PIPELINE_ID_DUPLICATE(id)];
	seen.add(id);
	const name = raw.name === undefined || raw.name === "" ? undefined : str(raw.name)?.trim();
	if (name !== undefined && (!name || name.length > LOG_PIPELINE_LIMITS.nameLength)) return [m.LOG_PIPELINE_NAME_INVALID(LOG_PIPELINE_LIMITS.nameLength)];
	const [whenErr, when] = parseConditions(raw.when);
	if (whenErr) return [whenErr];
	const base = { id, enabled: raw.enabled !== false, ...(name ? { name } : {}), ...(when ? { when } : {}) };

	switch (type) {
		case "parse_json": {
			const [srcErr, src] = parseSource(raw);
			if (srcErr || !src) return [srcErr];
			const [prefixErr, prefix] = parsePrefix(raw);
			if (prefixErr) return [prefixErr];
			let messageKey: string | undefined;
			if (raw.messageKey !== undefined && raw.messageKey !== "") {
				if (!isAttributeKey(raw.messageKey)) return [m.LOG_PIPELINE_KEY_INVALID];
				messageKey = raw.messageKey;
			}
			return [null, { ...base, type, ...src, ...(prefix ? { prefix } : {}), ...(messageKey ? { messageKey } : {}) }];
		}
		case "parse_regex":
		case "parse_grok": {
			const [srcErr, src] = parseSource(raw);
			if (srcErr || !src) return [srcErr];
			const [prefixErr, prefix] = parsePrefix(raw);
			if (prefixErr) return [prefixErr];
			const pattern = str(raw.pattern);
			if (!pattern) return [m.LOG_PIPELINE_PATTERN_LENGTH(LOG_PIPELINE_LIMITS.patternLength)];
			if (type === "parse_grok") {
				const expanded = expandGrok(pattern);
				if (!expanded.ok) return [m.LOG_PIPELINE_GROK_UNKNOWN(expanded.unknown)];
				if (!expanded.fields.length) return [m.LOG_PIPELINE_NO_FIELDS];
				if (expanded.fields.some((f) => !isWritableKey(f))) return [m.LOG_PIPELINE_KEY_INVALID];
				if (pattern.length > LOG_PIPELINE_LIMITS.patternLength) return [m.LOG_PIPELINE_PATTERN_LENGTH(LOG_PIPELINE_LIMITS.patternLength)];
				try {
					compileRe2(expanded.regex);
				} catch {
					return [m.LOG_PIPELINE_PATTERN_INVALID];
				}
			} else {
				const err = checkPattern(pattern);
				if (err) return [err];
				const groups = Object.keys(compileRe2(pattern).namedGroups());
				if (!groups.length) return [m.LOG_PIPELINE_NO_FIELDS];
			}
			return [null, { ...base, type, pattern, ...src, ...(prefix ? { prefix } : {}) }];
		}
		case "remap": {
			const list = raw.mappings;
			if (!Array.isArray(list) || !list.length || list.length > LOG_PIPELINE_LIMITS.mappings) return [m.LOG_PIPELINE_MAPPINGS_INVALID(LOG_PIPELINE_LIMITS.mappings)];
			const mappings: { from: string; to: string; keep?: boolean }[] = [];
			for (const entry of list) {
				if (!isObj(entry) || !isAttributeKey(entry.from) || !isWritableKey(entry.to) || entry.from === entry.to) return [m.LOG_PIPELINE_MAPPINGS_INVALID(LOG_PIPELINE_LIMITS.mappings)];
				mappings.push({ from: entry.from, to: entry.to, ...(entry.keep === true ? { keep: true } : {}) });
			}
			return [null, { ...base, type, mappings }];
		}
		case "drop":
			// Dropping every line is never what anyone means; a drop names which.
			if (!when) return [m.LOG_PIPELINE_DROP_NEEDS_CONDITION];
			return [null, { ...base, type }];
		case "redact": {
			const target = raw.target === undefined ? "all" : raw.target;
			if (target !== "body" && target !== "attributes" && target !== "all") return [m.LOG_PIPELINE_PROCESSOR_INVALID];
			const replacement = raw.replacement === undefined || raw.replacement === "" ? undefined : str(raw.replacement);
			if (replacement !== undefined && (!replacement || replacement.length > LOG_PIPELINE_LIMITS.replacementLength)) return [m.LOG_PIPELINE_VALUE_INVALID(LOG_PIPELINE_LIMITS.replacementLength)];
			const builtin = raw.builtin as LogRedactionBuiltin | undefined;
			if (builtin !== undefined && builtin !== null) {
				if (!BUILTIN_NAMES.includes(builtin)) return [m.LOG_PIPELINE_PROCESSOR_INVALID];
				return [null, { ...base, type, target, builtin, ...(replacement ? { replacement } : {}) }];
			}
			const err = checkPattern(raw.pattern);
			if (err) return [err];
			return [null, { ...base, type, target, pattern: raw.pattern as string, ...(replacement ? { replacement } : {}) }];
		}
		case "set_severity": {
			if (raw.level !== undefined && raw.level !== null && raw.level !== "") {
				if (!LOG_SEVERITIES.includes(raw.level as LogSeverity)) return [m.LOG_PIPELINE_SEVERITY_INVALID];
				return [null, { ...base, type, level: raw.level as LogSeverity }];
			}
			if (!isAttributeKey(raw.fromKey)) return [m.LOG_PIPELINE_SEVERITY_INVALID];
			return [null, { ...base, type, fromKey: raw.fromKey }];
		}
	}
	return [m.LOG_PIPELINE_PROCESSOR_INVALID];
}

/** Checks a pipeline from a request body. The answer is a message to show, or the pipeline as it will be saved. */
export function parseLogPipeline(body: unknown): [string | null, LogPipelineConfig?] {
	const m = getMessage();
	if (!isObj(body)) return [m.MALFORMED_INPUTS];
	const list = body.processors;
	if (!Array.isArray(list) || list.length > LOG_PIPELINE_LIMITS.processors) return [m.LOG_PIPELINE_TOO_MANY(LOG_PIPELINE_LIMITS.processors)];
	const seen = new Set<string>();
	const processors: LogProcessor[] = [];
	for (const [index, raw] of list.entries()) {
		const [err, processor] = parseProcessor(raw, seen);
		if (err || !processor) return [m.LOG_PIPELINE_STEP_ERROR(index + 1, err || m.LOG_PIPELINE_PROCESSOR_INVALID)];
		processors.push(processor);
	}
	return [null, { enabled: body.enabled !== false, processors }];
}

/** What is stored, read back: anything that no longer checks is left out rather than run. */
export function storedLogPipeline(enabled: boolean, processors: unknown): LogPipelineConfig {
	const [, parsed] = parseLogPipeline({ enabled, processors });
	if (parsed) return parsed;
	const seen = new Set<string>();
	const kept: LogProcessor[] = [];
	for (const raw of Array.isArray(processors) ? processors : []) {
		const [, p] = parseProcessor(raw, seen);
		if (p) kept.push(p);
	}
	return { enabled, processors: kept };
}
