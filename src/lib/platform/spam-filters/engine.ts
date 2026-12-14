import { anyValueToString } from "@/lib/platform/otlp/rows";
import { severityFromText } from "@/lib/platform/logs/pipeline/engine";
import {
	RESERVED_PREFIX,
	SEVERITY_RANGES,
	type SpamFilterCondition,
	type SpamFilterRule,
	type SpamFilterSeverity,
	type SpamFilterSignal,
} from "@/lib/platform/spam-filters/model";

// SHIELD: spam filters — running an environment's rules on a decoded OTLP
// export request, in place. Records a rule drops leave their list; nothing
// else about any record changes.
//
// How a record is decided:
// - Rules are tried in order. A monitor-mode rule that matches is counted
//   (what it would have dropped) and the next rule is tried, so a dry run
//   never changes what another rule does. The first enforcing rule that
//   matches decides.
// - A record carrying Shield360's own security attributes (shield360.*), and
//   with "keep errors" on a failing record, is kept and counted as guarded.
// - "sample" keeps keepPercent of what matches, decided by a hash of the
//   trace id, so every span of a trace that matches a rule gets the same
//   answer, on every pod and in every batch. A log line with a trace id is
//   sampled with its trace; one without, by its own time and text.
// - When a rule drops a trace's root span, the rest of that trace in the
//   same export is dropped with it (unless guarded), so a health check does
//   not leave its child spans behind. Spans of that trace exported in a
//   later batch are only dropped if they match a rule themselves.
//
// Budget: rules and conditions are capped (model.ts), every comparison is a
// plain string operation, and a request stops being filtered once
// SPAM_FILTER_BUDGET_MS is spent: the records left are kept.

export const SPAM_FILTER_BUDGET_MS = Math.max(5, Number(process.env.SHIELD360_SPAM_FILTER_BUDGET_MS) || 50);

type Obj = Record<string, unknown>;
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

export type CompiledSpamFilters = { version: string; bySignal: Record<SpamFilterSignal, SpamFilterRule[]> };

export function compileSpamFilters(rules: SpamFilterRule[], version = ""): CompiledSpamFilters {
	const bySignal: CompiledSpamFilters["bySignal"] = { spans: [], logs: [], metrics: [] };
	for (const rule of [...rules].sort((a, b) => a.position - b.position)) {
		if (rule.enabled) bySignal[rule.signal].push(rule);
	}
	return { version, bySignal };
}

/** What one rule did with one request (or, added up, one hour). */
export type RuleCounts = {
	/** Records the rule's conditions matched. */
	matched: number;
	/** Dropped (enforce mode). */
	dropped: number;
	/** Would have been dropped (monitor mode); nothing was. */
	wouldDrop: number;
	/** Kept by sampling. */
	sampledKept: number;
	/** Kept because they failed (keep errors) or carry security attributes. */
	guarded: number;
	/** Estimated bytes of what was, or would have been, dropped. */
	bytes: number;
	/** RED of the dropped spans, measured before they were dropped. */
	droppedErrors: number;
	droppedDurationMs: number;
};
export const emptyRuleCounts = (): RuleCounts => ({ matched: 0, dropped: 0, wouldDrop: 0, sampledKept: 0, guarded: 0, bytes: 0, droppedErrors: 0, droppedDurationMs: 0 });
export type SpamFilterCounts = Map<string, RuleCounts>;

export function addRuleCounts(into: RuleCounts, from: RuleCounts) {
	for (const k of Object.keys(into) as (keyof RuleCounts)[]) into[k] += from[k];
}

// ---- reading a record -------------------------------------------------------

function hasReservedAttribute(attributes: unknown): boolean {
	for (const a of list(attributes)) {
		if (a && typeof a.key === "string" && a.key.startsWith(RESERVED_PREFIX)) return true;
	}
	return false;
}

/** The level of a log record's severity number, or of its text when it has no number. */
export function logSeverityNumber(record: Obj): number {
	const n = record.severityNumber;
	if (typeof n === "number" && n > 0) return n;
	if (typeof n === "string") {
		const asNumber = Number(n);
		if (Number.isInteger(asNumber) && asNumber > 0) return asNumber;
		// protobuf enums arrive as names: SEVERITY_NUMBER_DEBUG2
		const named = /^SEVERITY_NUMBER_([A-Z]+)(\d?)$/.exec(n);
		if (named && named[1] in SEVERITY_RANGES) return SEVERITY_RANGES[named[1] as SpamFilterSeverity][0] + (named[2] ? Number(named[2]) - 1 : 0);
	}
	const level = severityFromText(typeof record.severityText === "string" ? record.severityText : "");
	return level ? SEVERITY_RANGES[level][0] : 0;
}

/** Hex for a trace id in either encoding (OTLP/JSON hex, protobuf base64). */
export function traceIdHex(value: unknown): string {
	if (typeof value !== "string" || !value) return "";
	if (/^[0-9a-fA-F]{32}$/.test(value)) return value.toLowerCase();
	if (/^[A-Za-z0-9+/]{22}==$/.test(value)) return Buffer.from(value, "base64").toString("hex");
	return value.toLowerCase();
}

/** FNV-1a, 32 bits: fast, and the same on every pod. */
export function fnv1a(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

/** Whether a record whose sampling key is `key` is in the kept `percent`. Deterministic. */
export function sampledIn(key: string, percent: number): boolean {
	return fnv1a(key) % 10_000 < percent * 100;
}

type View = {
	resource: Obj;
	/** The record's own attribute list. */
	attributes: unknown;
	name?: string;
	body?: string;
	severity?: number;
	/** The record's attributes by key, made on first use. */
	map?: AttributeMap;
};

/** Attribute values by key, turned into text only when read; the first entry of a key wins. */
type AttributeMap = { raw: Map<string, unknown>; text: Map<string, string> };
function attributeMap(attributes: unknown): AttributeMap {
	const raw = new Map<string, unknown>();
	for (const a of list(attributes)) {
		if (a && typeof a.key === "string" && !raw.has(a.key)) raw.set(a.key, a.value);
	}
	return { raw, text: new Map() };
}
function read(map: AttributeMap, key: string): string | undefined {
	const known = map.text.get(key);
	if (known !== undefined) return known;
	if (!map.raw.has(key)) return undefined;
	const text = anyValueToString(map.raw.get(key));
	map.text.set(key, text);
	return text;
}

/** A resource's attributes are read once per request, whatever the number of its records. */
const RESOURCE_MAPS = new WeakMap<Obj, AttributeMap>();
function resourceAttribute(resource: Obj, key: string): string | undefined {
	let map = RESOURCE_MAPS.get(resource);
	if (!map) RESOURCE_MAPS.set(resource, (map = attributeMap(resource.attributes)));
	return read(map, key);
}

function recordAttribute(v: View, key: string): string | undefined {
	if (!v.map) v.map = attributeMap(v.attributes);
	return read(v.map, key);
}

function fieldValue(c: SpamFilterCondition, v: View): string | undefined {
	switch (c.field) {
		case "service.name":
			return resourceAttribute(v.resource, "service.name");
		case "resource_attribute":
			return resourceAttribute(v.resource, c.key || "");
		case "span.name":
		case "metric.name":
			return v.name;
		case "http.route":
			return recordAttribute(v, "http.route");
		case "url.path":
			return recordAttribute(v, "url.path");
		case "span_attribute":
		case "log_attribute":
			return recordAttribute(v, c.key || "");
		case "body":
			return v.body;
		default:
			return undefined;
	}
}

export function conditionMatches(c: SpamFilterCondition, v: View): boolean {
	if (c.field === "severity") {
		const n = v.severity ?? 0;
		if (!n) return false;
		const [first, last] = SEVERITY_RANGES[c.value as SpamFilterSeverity] || [0, -1];
		return c.op === "at_most" ? n <= last : n >= first && n <= last;
	}
	// A missing value and an empty one are the same, as they are in storage.
	const value = fieldValue(c, v) ?? "";
	const want = c.value ?? "";
	switch (c.op) {
		case "exists":
			return value !== "";
		case "equals":
			return value === want;
		case "not_equals":
			return value !== want;
		case "contains":
			return value.includes(want);
		case "starts_with":
			return value.startsWith(want);
		case "ends_with":
			return value.endsWith(want);
		case "in":
			return !!c.values?.includes(value);
		default:
			return false;
	}
}

export function ruleMatches(rule: SpamFilterRule, v: View): boolean {
	for (const c of rule.conditions) if (!conditionMatches(c, v)) return false;
	return true;
}

function attributesBytes(attributes: unknown): number {
	let n = 0;
	for (const a of list(attributes)) {
		const value = obj(a.value);
		n += String(a.key ?? "").length + (typeof value.stringValue === "string" ? value.stringValue.length : 8) + 4;
	}
	return n;
}

/** A rough size of a record as stored: a fixed row cost plus its text. Shown as an estimate. */
export function estimateBytes(record: Obj, extra = 0): number {
	return 96 + attributesBytes(record.attributes) + extra;
}

// ---- deciding ---------------------------------------------------------------

type Decision = { drop: boolean; ruleId?: string };

type Subject = {
	view: View;
	/** Sampling key; a trace id where there is one. */
	key: string;
	error: boolean;
	/** Read only once a rule matches: most records match none. */
	guarded: () => boolean;
	bytes: () => number;
	durationMs: number;
};

/** A value worked out on first use. */
function once<T>(work: () => T): () => T {
	let done = false;
	let value: T;
	return () => {
		if (!done) {
			value = work();
			done = true;
		}
		return value;
	};
}

function countsFor(counts: SpamFilterCounts, id: string): RuleCounts {
	let c = counts.get(id);
	if (!c) {
		c = emptyRuleCounts();
		counts.set(id, c);
	}
	return c;
}

function decide(rules: SpamFilterRule[], s: Subject, counts: SpamFilterCounts, monitored?: (ruleId: string) => void): Decision {
	for (const rule of rules) {
		if (!ruleMatches(rule, s.view)) continue;
		const c = countsFor(counts, rule.id);
		c.matched += 1;
		if ((rule.keepErrors && s.error) || s.guarded()) {
			c.guarded += 1;
			if (rule.mode === "enforce") return { drop: false, ruleId: rule.id };
			continue;
		}
		const out = rule.action === "drop" || !sampledIn(`${rule.id}:${s.key}`, rule.keepPercent ?? 100);
		if (!out) {
			c.sampledKept += 1;
			if (rule.mode === "enforce") return { drop: false, ruleId: rule.id };
			continue;
		}
		c.bytes += s.bytes();
		if (rule.mode === "monitor") {
			c.wouldDrop += 1;
			monitored?.(rule.id);
			continue;
		}
		c.dropped += 1;
		if (s.error) c.droppedErrors += 1;
		c.droppedDurationMs += s.durationMs;
		return { drop: true, ruleId: rule.id };
	}
	return { drop: false };
}

function spanError(span: Obj): boolean {
	const code = obj(span.status).code;
	return code === 2 || code === "STATUS_CODE_ERROR" || code === "2";
}

function spanDurationMs(span: Obj): number {
	const start = Number(span.startTimeUnixNano);
	const end = Number(span.endTimeUnixNano);
	return Number.isFinite(start) && Number.isFinite(end) && end > start ? (end - start) / 1e6 : 0;
}

function isRoot(span: Obj): boolean {
	const parent = span.parentSpanId;
	return typeof parent !== "string" || parent === "" || /^0+$/.test(parent) || parent === "AAAAAAAAAAA=";
}

type Clock = () => number;
const now: Clock = () => performance.now();

function overBudget(started: number, budgetMs: number, clock: Clock, i: number): boolean {
	return (i & 63) === 0 && clock() - started > budgetMs;
}

/** Spans: drops in place and answers what each rule did. */
export function filterTraces(rules: SpamFilterRule[], request: Obj, budgetMs = SPAM_FILTER_BUDGET_MS, clock: Clock = now): SpamFilterCounts {
	const counts: SpamFilterCounts = new Map();
	if (!rules.length) return counts;
	const started = clock();
	let seen = 0;
	let stopped = false;
	// Traces whose root an enforcing rule dropped, and those a monitor rule would have.
	const droppedTraces = new Map<string, string>();
	const monitoredTraces = new Map<string, Set<string>>();
	const subjects: { scope: Obj; span: Obj; subject: Subject; decision: Decision; monitoredBy: string[] }[] = [];

	for (const rs of list(request.resourceSpans)) {
		const resource = obj(rs.resource);
		for (const ss of list(rs.scopeSpans)) {
			for (const span of list(ss.spans)) {
				if (!span || typeof span !== "object") continue;
				if (stopped || overBudget(started, budgetMs, clock, seen++)) {
					stopped = true;
					continue;
				}
				const key = traceIdHex(span.traceId);
				const subject: Subject = {
					view: { resource, attributes: span.attributes, name: typeof span.name === "string" ? span.name : "" },
					key: key || String(span.spanId ?? ""),
					error: spanError(span),
					guarded: once(() => hasReservedAttribute(span.attributes)),
					bytes: once(() => estimateBytes(span, String(span.name ?? "").length + 64)),
					durationMs: spanDurationMs(span),
				};
				const monitoredBy: string[] = [];
				const decision = decide(rules, subject, counts, (id) => monitoredBy.push(id));
				if (key && isRoot(span)) {
					if (decision.drop && decision.ruleId) droppedTraces.set(key, decision.ruleId);
					for (const id of monitoredBy) {
						let set = monitoredTraces.get(id);
						if (!set) monitoredTraces.set(id, (set = new Set()));
						set.add(key);
					}
				}
				subjects.push({ scope: ss, span, subject, decision, monitoredBy });
			}
		}
	}

	// The rest of a dropped root's trace, in this export.
	const dropped = new Set<Obj>();
	for (const { span, subject, decision, monitoredBy } of subjects) {
		if (decision.drop) {
			dropped.add(span);
			continue;
		}
		const key = subject.key;
		if (!key || subject.error || subject.guarded()) continue;
		const ruleId = droppedTraces.get(key);
		// Only spans no enforcing rule kept on purpose (sampled in, guarded).
		if (ruleId && !decision.ruleId) {
			const c = countsFor(counts, ruleId);
			c.matched += 1;
			c.dropped += 1;
			c.bytes += subject.bytes();
			c.droppedDurationMs += subject.durationMs;
			dropped.add(span);
			continue;
		}
		for (const [id, set] of monitoredTraces) {
			if (!monitoredBy.includes(id) && set.has(key)) {
				const c = countsFor(counts, id);
				c.matched += 1;
				c.wouldDrop += 1;
				c.bytes += subject.bytes();
			}
		}
	}
	if (dropped.size) {
		for (const rs of list(request.resourceSpans)) {
			for (const ss of list(rs.scopeSpans)) {
				if (Array.isArray(ss.spans)) ss.spans = (ss.spans as Obj[]).filter((s) => !dropped.has(s));
			}
		}
	}
	return counts;
}

/** Logs: drops in place and answers what each rule did. */
export function filterLogs(rules: SpamFilterRule[], request: Obj, budgetMs = SPAM_FILTER_BUDGET_MS, clock: Clock = now): SpamFilterCounts {
	const counts: SpamFilterCounts = new Map();
	if (!rules.length) return counts;
	const started = clock();
	let seen = 0;
	let stopped = false;
	for (const rl of list(request.resourceLogs)) {
		const resource = obj(rl.resource);
		for (const sl of list(rl.scopeLogs)) {
			if (!Array.isArray(sl.logRecords)) continue;
			const kept: unknown[] = [];
			for (const record of sl.logRecords as Obj[]) {
				if (!record || typeof record !== "object" || stopped || overBudget(started, budgetMs, clock, seen++)) {
					if (record && typeof record === "object" && !stopped) stopped = true;
					kept.push(record);
					continue;
				}
				const body = anyValueToString(record.body);
				const severity = logSeverityNumber(record);
				const trace = traceIdHex(record.traceId);
				const subject: Subject = {
					view: { resource, attributes: record.attributes, body, severity },
					key: trace || `${String(record.timeUnixNano ?? record.observedTimeUnixNano ?? "")}:${body.slice(0, 256)}`,
					error: severity >= SEVERITY_RANGES.ERROR[0],
					guarded: once(() => hasReservedAttribute(record.attributes)),
					bytes: once(() => estimateBytes(record, body.length)),
					durationMs: 0,
				};
				if (decide(rules, subject, counts).drop) continue;
				kept.push(record);
			}
			sl.logRecords = kept;
		}
	}
	return counts;
}

const POINT_KINDS = ["gauge", "sum", "histogram", "exponentialHistogram", "summary"] as const;

function dataPointsOf(metric: Obj): Obj[] {
	for (const kind of POINT_KINDS) {
		const data = metric[kind];
		if (data && typeof data === "object") return list((data as Obj).dataPoints);
	}
	return [];
}

/** Metrics: whole metrics are kept or dropped; counts are data points. */
export function filterMetrics(rules: SpamFilterRule[], request: Obj, budgetMs = SPAM_FILTER_BUDGET_MS, clock: Clock = now): SpamFilterCounts {
	const counts: SpamFilterCounts = new Map();
	if (!rules.length) return counts;
	const started = clock();
	let seen = 0;
	let stopped = false;
	for (const rm of list(request.resourceMetrics)) {
		const resource = obj(rm.resource);
		for (const sm of list(rm.scopeMetrics)) {
			if (!Array.isArray(sm.metrics)) continue;
			const kept: unknown[] = [];
			for (const metric of sm.metrics as Obj[]) {
				if (!metric || typeof metric !== "object" || stopped || overBudget(started, budgetMs, clock, seen++)) {
					if (metric && typeof metric === "object" && !stopped) stopped = true;
					kept.push(metric);
					continue;
				}
				const points = dataPointsOf(metric);
				const n = Math.max(1, points.length);
				const local: SpamFilterCounts = new Map();
				const decision = decide(
					rules,
					{
						view: { resource, attributes: undefined, name: typeof metric.name === "string" ? metric.name : "" },
						key: String(metric.name ?? ""),
						error: false,
						guarded: once(() => points.some((p) => hasReservedAttribute(p.attributes))),
						bytes: once(() => points.reduce((sum, p) => sum + estimateBytes(p, 32), 0) || 128),
						durationMs: 0,
					},
					local
				);
				// One decision per metric, counted once per data point.
				for (const [id, c] of local) {
					const into = countsFor(counts, id);
					into.matched += c.matched * n;
					into.dropped += c.dropped * n;
					into.wouldDrop += c.wouldDrop * n;
					into.sampledKept += c.sampledKept * n;
					into.guarded += c.guarded * n;
					into.bytes += c.bytes;
				}
				if (!decision.drop) kept.push(metric);
			}
			sm.metrics = kept;
		}
	}
	return counts;
}

export function runSpamFilters(compiled: CompiledSpamFilters, signal: "traces" | "logs" | "metrics", request: Obj, budgetMs = SPAM_FILTER_BUDGET_MS, clock: Clock = now): SpamFilterCounts {
	if (signal === "traces") return filterTraces(compiled.bySignal.spans, request, budgetMs, clock);
	if (signal === "logs") return filterLogs(compiled.bySignal.logs, request, budgetMs, clock);
	return filterMetrics(compiled.bySignal.metrics, request, budgetMs, clock);
}
