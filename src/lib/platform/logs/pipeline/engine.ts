import { RE2JS } from "re2js";
import { anyValueToString } from "@/lib/platform/otlp/rows";
import { expandGrok } from "@/lib/platform/logs/pipeline/grok";
import {
	LOG_REDACTION_BUILTINS,
	RESERVED_PREFIX,
	SEVERITY_NUMBERS,
	type LogCondition,
	type LogPipelineConfig,
	type LogProcessor,
	type LogSeverity,
} from "@/lib/platform/logs/pipeline/model";

// SHIELD: log pipelines — running one on decoded OTLP log records, in place.
//
// Budgets, so a pipeline can never hold ingest up or lose a line:
// - Patterns are RE2 (linear time). Parsing and `matches` read at most
//   MAX_FIELD_CHARS of a field; a longer field skips that parser.
// - Each request has a CPU budget (LOG_PIPELINE_BUDGET_MS). Once it is spent,
//   the lines left go through with only their redaction steps run.
// - A step that throws is skipped for that line and the line is kept.
//   Redaction fails closed: the text it could not check is replaced.
// Lines are dropped only by a drop step whose conditions they match. Every
// failure, skip and drop is counted, and a line a step failed or skipped on
// says so in shield360.pipeline.* attributes, which the log explorer can
// filter on.

export const MAX_FIELD_CHARS = 16_384;
export const MAX_PARSED_FIELDS = 64;
const MAX_JSON_DEPTH = 3;
export const LOG_PIPELINE_BUDGET_MS = Math.max(10, Number(process.env.SHIELD360_LOG_PIPELINE_BUDGET_MS) || 250);

export const PIPELINE_FAILED_ATTRIBUTE = "shield360.pipeline.failed";
export const PIPELINE_SKIPPED_ATTRIBUTE = "shield360.pipeline.skipped";
const REDACTION_FAILED = "[REDACTED: not checked]";

type Obj = Record<string, unknown>;
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

type CompiledCondition = LogCondition & { re?: RE2JS };
type Step = { p: LogProcessor; re?: RE2JS; fields?: string[]; when?: CompiledCondition[]; replacement?: string };
export type CompiledLogPipeline = { version: number; steps: Step[] };

export type LogPipelineCounts = { seen: number; dropped: number; failed: number; skipped: number; lastFailure?: string };
export const emptyCounts = (): LogPipelineCounts => ({ seen: 0, dropped: 0, failed: 0, skipped: 0 });

export function compileLogPipeline(config: LogPipelineConfig, version = 0): CompiledLogPipeline {
	if (!config.enabled) return { version, steps: [] };
	const steps: Step[] = [];
	for (const p of config.processors) {
		if (!p.enabled) continue;
		const when = p.when?.map((c) => (c.op === "matches" && c.value ? { ...c, re: RE2JS.compile(c.value) } : c));
		const step: Step = { p, ...(when ? { when } : {}) };
		if (p.type === "parse_regex") step.re = RE2JS.compile(p.pattern);
		if (p.type === "parse_grok") {
			const expanded = expandGrok(p.pattern);
			if (!expanded.ok) continue;
			step.re = RE2JS.compile(expanded.regex);
			step.fields = expanded.fields;
		}
		if (p.type === "redact") {
			step.re = RE2JS.compile(p.builtin ? LOG_REDACTION_BUILTINS[p.builtin] : p.pattern || "");
			step.replacement = RE2JS.quoteReplacement(p.replacement || `[REDACTED${p.builtin ? `:${p.builtin}` : ""}]`);
		}
		steps.push(step);
	}
	return { version, steps };
}

// ---- a record's fields ------------------------------------------------------

function attributes(record: Obj): Obj[] {
	if (!Array.isArray(record.attributes)) record.attributes = [];
	return record.attributes as Obj[];
}
export function getAttribute(record: Obj, key: string): string | undefined {
	const entry = list(record.attributes).find((a) => a && a.key === key);
	return entry ? anyValueToString(entry.value) : undefined;
}
export function setAttribute(record: Obj, key: string, value: string) {
	const attrs = attributes(record);
	const entry = attrs.find((a) => a && a.key === key);
	if (entry) entry.value = { stringValue: value };
	else attrs.push({ key, value: { stringValue: value } });
}
function deleteAttribute(record: Obj, key: string) {
	record.attributes = list(record.attributes).filter((a) => !a || a.key !== key);
}
const bodyOf = (record: Obj) => anyValueToString(record.body);
const setBody = (record: Obj, text: string) => {
	record.body = { stringValue: text };
};
/** The level text, or the level its severity number names when there is no text. */
function severityOf(record: Obj): string {
	if (typeof record.severityText === "string" && record.severityText) return record.severityText;
	const n = record.severityNumber;
	if (typeof n === "number") return severityFromText(String(n)) || "";
	if (typeof n === "string") return severityFromText(n.replace(/^SEVERITY_NUMBER_/, "").replace(/\d+$/, "")) || severityFromText(n) || "";
	return "";
}

function sourceText(record: Obj, p: { source: "body" | "attribute"; sourceKey?: string }): string | undefined {
	return p.source === "attribute" ? (p.sourceKey ? getAttribute(record, p.sourceKey) : undefined) : bodyOf(record);
}

/** A level from text such as "warning", "ERR" or "17". */
export function severityFromText(text: string | undefined): LogSeverity | null {
	const v = (text || "").trim().toLowerCase();
	if (!v) return null;
	const n = Number(v);
	if (Number.isInteger(n) && n >= 1 && n <= 24) return n >= 21 ? "FATAL" : n >= 17 ? "ERROR" : n >= 13 ? "WARN" : n >= 9 ? "INFO" : n >= 5 ? "DEBUG" : "TRACE";
	if (v === "trace" || v === "verbose") return "TRACE";
	if (v === "debug" || v === "dbg") return "DEBUG";
	if (v === "info" || v === "information" || v === "informational" || v === "notice" || v === "log") return "INFO";
	if (v === "warn" || v === "warning") return "WARN";
	if (v === "error" || v === "err" || v === "severe") return "ERROR";
	if (["fatal", "critical", "crit", "panic", "emergency", "emerg", "alert"].includes(v)) return "FATAL";
	return null;
}

function conditionHolds(c: CompiledCondition, record: Obj, service: string): boolean {
	const actual = c.field === "body" ? bodyOf(record) : c.field === "severity" ? severityOf(record) : c.field === "service" ? service : c.key ? getAttribute(record, c.key) : undefined;
	if (c.op === "exists") return actual !== undefined && actual !== "";
	const text = actual ?? "";
	const value = c.value ?? "";
	switch (c.op) {
		case "contains":
			return text.toLowerCase().includes(value.toLowerCase());
		case "equals":
			return c.field === "severity" ? text.toUpperCase() === value.toUpperCase() : text === value;
		case "not_equals":
			return c.field === "severity" ? text.toUpperCase() !== value.toUpperCase() : text !== value;
		case "starts_with":
			return text.startsWith(value);
		case "matches":
			return !!c.re && c.re.matcher(text.slice(0, MAX_FIELD_CHARS)).find();
	}
	return false;
}

function flatten(value: unknown, prefix: string, out: [string, string][], depth: number) {
	if (out.length >= MAX_PARSED_FIELDS) return;
	if (value && typeof value === "object" && !Array.isArray(value) && depth < MAX_JSON_DEPTH) {
		for (const [k, v] of Object.entries(value as Obj)) {
			if (out.length >= MAX_PARSED_FIELDS) return;
			flatten(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
		}
		return;
	}
	if (value === null || value === undefined) return;
	out.push([prefix, typeof value === "string" ? value : JSON.stringify(value)]);
}

const VALID_KEY = /^[A-Za-z0-9_.:@/-]{1,128}$/;
function writeParsed(record: Obj, fields: [string, string][], prefix: string | undefined) {
	for (const [k, v] of fields) {
		const key = prefix ? `${prefix}.${k}` : k;
		// Parsed text never sets Shield360's own attributes.
		if (!VALID_KEY.test(key) || key.startsWith(RESERVED_PREFIX)) continue;
		setAttribute(record, key, v);
	}
}

type StepResult = "ok" | "drop" | "skip";

function runStep(step: Step, record: Obj): StepResult {
	const p = step.p;
	switch (p.type) {
		case "parse_json": {
			const text = sourceText(record, p);
			if (text === undefined) return "ok";
			if (text.length > MAX_FIELD_CHARS) return "skip";
			const trimmed = text.trim();
			if (!trimmed.startsWith("{")) return "ok";
			let parsed: unknown;
			try {
				parsed = JSON.parse(trimmed);
			} catch {
				// Not JSON is not a failure: most pipelines parse some lines and not others.
				return "ok";
			}
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "ok";
			const fields: [string, string][] = [];
			const message = p.messageKey ? (parsed as Obj)[p.messageKey] : undefined;
			flatten(p.messageKey ? Object.fromEntries(Object.entries(parsed as Obj).filter(([k]) => k !== p.messageKey)) : parsed, "", fields, 0);
			writeParsed(record, fields, p.prefix);
			if (typeof message === "string") setBody(record, message);
			return "ok";
		}
		case "parse_regex":
		case "parse_grok": {
			const text = sourceText(record, p);
			if (text === undefined || !step.re) return "ok";
			if (text.length > MAX_FIELD_CHARS) return "skip";
			const matcher = step.re.matcher(text);
			if (!matcher.find()) return "ok";
			const fields: [string, string][] = [];
			if (step.fields) {
				step.fields.forEach((field, index) => {
					const value = matcher.group(index + 1);
					if (value !== null && value !== undefined) fields.push([field, value]);
				});
			} else {
				for (const name of Object.keys(step.re.namedGroups())) {
					const value = matcher.group(name);
					if (value !== null && value !== undefined) fields.push([name, value]);
				}
			}
			writeParsed(record, fields, p.prefix);
			return "ok";
		}
		case "remap": {
			for (const { from, to, keep } of p.mappings) {
				const entry = list(record.attributes).find((a) => a && a.key === from);
				if (!entry) continue;
				const value = entry.value;
				if (!keep) deleteAttribute(record, from);
				deleteAttribute(record, to);
				attributes(record).push({ key: to, value });
			}
			return "ok";
		}
		case "drop":
			return "drop";
		case "redact": {
			const re = step.re as RE2JS;
			const replacement = step.replacement as string;
			if (p.target !== "attributes") {
				const text = bodyOf(record);
				if (text) {
					const next = re.matcher(text).replaceAll(replacement);
					if (next !== text) setBody(record, next);
				}
			}
			if (p.target !== "body") {
				for (const a of list(record.attributes)) {
					const value = obj(a?.value);
					if (typeof value.stringValue !== "string" || String(a.key).startsWith(RESERVED_PREFIX)) continue;
					const next = re.matcher(value.stringValue).replaceAll(replacement);
					if (next !== value.stringValue) a.value = { stringValue: next };
				}
			}
			return "ok";
		}
		case "set_severity": {
			const level = p.level ?? severityFromText(p.fromKey ? getAttribute(record, p.fromKey) : undefined);
			if (!level) return "ok";
			record.severityText = level;
			record.severityNumber = SEVERITY_NUMBERS[level];
			return "ok";
		}
	}
	return "ok";
}

/** Redaction that could not run leaves nothing it was meant to check. */
function failClosed(step: Step, record: Obj) {
	const p = step.p;
	if (p.type !== "redact") return;
	if (p.target !== "attributes") setBody(record, REDACTION_FAILED);
	if (p.target !== "body") {
		for (const a of list(record.attributes)) {
			if (typeof obj(a?.value).stringValue === "string" && !String(a.key).startsWith(RESERVED_PREFIX)) a.value = { stringValue: REDACTION_FAILED };
		}
	}
}

export type LineOutcome = { drop: boolean; failed: string[]; skipped: "budget" | "size" | null };

/** Runs the pipeline on one record in place. `overBudget` runs only redaction. */
export function runOnRecord(pipeline: CompiledLogPipeline, record: Obj, service: string, overBudget = false): LineOutcome {
	const failed: string[] = [];
	let skipped: LineOutcome["skipped"] = null;
	// Shield360's own markers come from the pipeline, never from the sender.
	deleteAttribute(record, PIPELINE_FAILED_ATTRIBUTE);
	deleteAttribute(record, PIPELINE_SKIPPED_ATTRIBUTE);
	for (const step of pipeline.steps) {
		if (overBudget && step.p.type !== "redact") {
			skipped = "budget";
			continue;
		}
		try {
			if (step.when && !step.when.every((c) => conditionHolds(c, record, service))) continue;
			const result = runStep(step, record);
			if (result === "drop") return { drop: true, failed, skipped };
			if (result === "skip") skipped ??= "size";
		} catch {
			failed.push(step.p.id);
			failClosed(step, record);
		}
	}
	if (failed.length) setAttribute(record, PIPELINE_FAILED_ATTRIBUTE, failed.join(","));
	if (skipped) setAttribute(record, PIPELINE_SKIPPED_ATTRIBUTE, skipped);
	return { drop: false, failed, skipped };
}

function serviceOf(resourceLogs: Obj): string {
	const entry = list(obj(resourceLogs.resource).attributes).find((a) => a && a.key === "service.name");
	return entry ? anyValueToString(entry.value) : "";
}

/**
 * Runs the pipeline over a decoded OTLP logs request in place: dropped lines
 * leave their scope's list, the rest are changed where they are.
 */
export function runOnLogsRequest(pipeline: CompiledLogPipeline, request: Obj, budgetMs = LOG_PIPELINE_BUDGET_MS, clock: () => number = () => performance.now()): LogPipelineCounts {
	const counts = emptyCounts();
	if (!pipeline.steps.length) return counts;
	const started = clock();
	for (const rl of list(request.resourceLogs)) {
		const service = serviceOf(rl);
		for (const sl of list(rl.scopeLogs)) {
			const kept: unknown[] = [];
			for (const record of list(sl.logRecords)) {
				if (!record || typeof record !== "object") {
					kept.push(record);
					continue;
				}
				counts.seen += 1;
				const outcome = runOnRecord(pipeline, record, service, clock() - started > budgetMs);
				if (outcome.failed.length) {
					counts.failed += 1;
					counts.lastFailure = outcome.failed[outcome.failed.length - 1];
				}
				if (outcome.skipped) counts.skipped += 1;
				if (outcome.drop) counts.dropped += 1;
				else kept.push(record);
			}
			if (Array.isArray(sl.logRecords)) sl.logRecords = kept;
		}
	}
	return counts;
}

// ---- preview ---------------------------------------------------------------

export type LogSample = { body: string; severityText?: string; service?: string; attributes?: Record<string, string> };
export type LogPreviewResult = {
	input: LogSample;
	dropped: boolean;
	failed: string[];
	skipped: string | null;
	output: { body: string; severityText: string; attributes: Record<string, string> } | null;
};

/** The pipeline on sample lines, nothing kept. */
export function previewLogPipeline(pipeline: CompiledLogPipeline, samples: LogSample[]): LogPreviewResult[] {
	return samples.map((sample) => {
		const record: Obj = {
			body: { stringValue: sample.body },
			severityText: sample.severityText || "",
			attributes: Object.entries(sample.attributes || {}).map(([key, value]) => ({ key, value: { stringValue: value } })),
		};
		const outcome = runOnRecord(pipeline, record, sample.service || "");
		const attrs: Record<string, string> = {};
		for (const a of list(record.attributes)) attrs[String(a.key)] = anyValueToString(a.value);
		return {
			input: sample,
			dropped: outcome.drop,
			failed: outcome.failed,
			skipped: outcome.skipped,
			output: outcome.drop ? null : { body: bodyOf(record), severityText: severityOf(record), attributes: attrs },
		};
	});
}
