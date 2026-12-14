// SHIELD: problem investigation — what a click on a problem's timeline entry,
// signal, recent change or top error opens: the evidence behind it, read on
// request and shaped here. Pure and client-safe: no database, network or
// secret. The server (investigation.ts) fills these shapes; the panel
// (components/(playground)/problems/investigation-panel.tsx) draws them.
//
// Events (deep-linked as ?event=<id>):
//   root                  the root cause started to degrade: a "what changed"
//                         investigation of the root, a baseline window (the
//                         hour before its start) against the degraded window
//   <type>:<sourceId>     one signal of the problem (signalKey in shared.ts)
//
// "Why" is ranked by a fixed rule (rankCauses), never by a model: each kind of
// evidence gets a strength from 0 to 1 by a formula written down below, the
// strongest first. Rex only explains the ranked list, on request.

import { PROBLEM_SIGNAL_TYPES, type ProblemSeverity, type ProblemSignalType } from "@/lib/problems/shared";

export const INVESTIGATION_LIMITS = {
	/** The baseline: this long before the root's start. */
	baselineMs: 60 * 60_000,
	/** The degraded window: from the start to the problem's end (or now), at least this long when time allows… */
	minDegradedMs: 5 * 60_000,
	/** …and at most this long. */
	maxDegradedMs: 2 * 60 * 60_000,
	/** Around an anomaly: the chart's reach before and after its start. */
	chartBeforeMs: 90 * 60_000,
	chartAfterMs: 60 * 60_000,
	/** The spike window compared with the hour before it. */
	spikeMs: 20 * 60_000,
	/** Rows of each table shown. */
	rows: 8,
	/** Example traces of each kind, logs shown. */
	traces: 5,
	logs: 10,
	/** Likely causes listed. */
	causes: 5,
	/** How long one answer is reused. */
	cacheMs: 60_000,
	/** Points a chart keeps. */
	maxPoints: 240,
} as const;

export const ROOT_EVENT = "root";
const EVENT_MAX = 320;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export type InvestigationEvent = { kind: "root" } | { kind: "signal"; type: ProblemSignalType; sourceId: string };

/** The event a deep link or request names, or null when it is not one. */
export function parseEventId(value: unknown): InvestigationEvent | null {
	if (typeof value !== "string" || !value || value.length > EVENT_MAX || CONTROL.test(value)) return null;
	if (value === ROOT_EVENT) return { kind: "root" };
	const at = value.indexOf(":");
	if (at <= 0) return null;
	const type = value.slice(0, at);
	const sourceId = value.slice(at + 1);
	if (!sourceId || !(PROBLEM_SIGNAL_TYPES as readonly string[]).includes(type)) return null;
	return { kind: "signal", type: type as ProblemSignalType, sourceId };
}

export const eventIdOf = (e: InvestigationEvent): string => (e.kind === "root" ? ROOT_EVENT : `${e.type}:${e.sourceId}`);

/** The parts of the root investigation a link can open at. */
export const INVESTIGATION_SECTIONS = ["why", "red", "endpoints", "dependencies", "errors", "logs", "infra", "changes", "cost", "traces"] as const;
export type InvestigationSection = (typeof INVESTIGATION_SECTIONS)[number];
export const parseSection = (value: unknown): InvestigationSection | null =>
	typeof value === "string" && (INVESTIGATION_SECTIONS as readonly string[]).includes(value) ? (value as InvestigationSection) : null;

export type Period = { from: number; to: number };

/**
 * The root investigation's windows: the hour before the start, against the
 * start to the problem's end (or now), at least minDegradedMs when the clock
 * allows and at most maxDegradedMs (`truncated` says the cap applied).
 */
export function investigationWindows(start: number, end: number | null, now: number): { baseline: Period; degraded: Period; truncated: boolean } {
	const s = Math.min(start, now);
	const stop = Math.min(end ?? now, now);
	let to = Math.max(stop, Math.min(s + INVESTIGATION_LIMITS.minDegradedMs, now));
	const truncated = to - s > INVESTIGATION_LIMITS.maxDegradedMs;
	if (truncated) to = s + INVESTIGATION_LIMITS.maxDegradedMs;
	return { baseline: { from: s - INVESTIGATION_LIMITS.baselineMs, to: s }, degraded: { from: s, to: Math.max(to, s + 1) }, truncated };
}

/** Around one signal: its chart's reach, the hour before it, and the spike itself. */
export function aroundWindows(at: number, lastAt: number, now: number): { chart: Period; before: Period; spike: Period } {
	const a = Math.min(at, now);
	const spikeEnd = Math.min(now, Math.max(a + INVESTIGATION_LIMITS.minDegradedMs, Math.min(lastAt || a, a + INVESTIGATION_LIMITS.spikeMs)));
	return {
		chart: { from: a - INVESTIGATION_LIMITS.chartBeforeMs, to: Math.min(now, a + INVESTIGATION_LIMITS.chartAfterMs) },
		before: { from: a - INVESTIGATION_LIMITS.baselineMs, to: a },
		spike: { from: a, to: Math.max(spikeEnd, a + 1) },
	};
}

// ---------------------------------------------------------------- shapes

export type Stat = { calls: number; errors: number; errorRate: number; p50: number | null; p95: number | null; p99: number | null };

export type Red = { requests: number; perMinute: number; errorRate: number; p50: number | null; p95: number | null; p99: number | null };

/** An endpoint or dependency before and after, with its change. */
export type ChangedRow = {
	name: string;
	/** Dependencies: database | external (a host the service calls). */
	kind?: "database" | "external";
	/** Dependencies: the database system or host; `name` is the statement or caller. */
	target?: string;
	before: Stat | null;
	after: Stat | null;
	/** p95 after minus before, ms (null when either is unknown). */
	p95Delta: number | null;
	errorRateDelta: number;
	isNew: boolean;
	/** Ordering: added latency × calls, an extra failure weighing one second. */
	impact: number;
};

export type ErrorChange = { operation: string; type: string; before: number; after: number; isNew: boolean; traceId: string; spanId: string };
export type PatternChange = { template: string; level: string; before: number; after: number; isNew: boolean };
export type ChangeItem = { kind: "deploy" | "flag" | "config"; label: string; at: number; minutesBefore: number; sameEntity: boolean };
export type TraceRef = { traceId: string; spanId: string; operation: string; ms: number; error: boolean; at: number };
/** A log line as the log panel reads it (ClickHouse column names). */
export type LogRow = Record<string, unknown> & { Timestamp: string; SeverityText: string; ServiceName: string; Body: string; TraceId: string; SpanId: string };
export type SeriesPoint = { at: number; value: number };
export type Band = { low: number; high: number; expected: number };
export type MetricSeries = { points: SeriesPoint[]; band: Band | null };
export type HostStat = { entity: string; cpu: number | null; memory: number | null };

export type CauseKind = "change" | "dependency" | "endpoint" | "new_error" | "traffic" | "infra" | "restart" | "log_pattern";

export type LikelyCause =
	| { kind: "change"; strength: number; section: "changes"; change: ChangeItem }
	| { kind: "dependency"; strength: number; section: "dependencies"; row: ChangedRow }
	| { kind: "endpoint"; strength: number; section: "endpoints"; row: ChangedRow }
	| { kind: "new_error"; strength: number; section: "errors"; error: ErrorChange; share: number }
	| { kind: "traffic"; strength: number; section: "red"; before: number; after: number; factor: number }
	| { kind: "infra"; strength: number; section: "infra"; entity: string; metric: "cpu" | "memory"; value: number }
	| { kind: "restart"; strength: number; section: "infra"; newInstances: number; goneInstances: number }
	| { kind: "log_pattern"; strength: number; section: "logs"; pattern: PatternChange };

export type RootInvestigation = {
	kind: "root";
	node: string;
	label: string;
	/** The traced service, or null when the root is a database, host, AI provider or MCP server. */
	service: string | null;
	windows: { baseline: Period; degraded: Period; truncated: boolean };
	red: { before: Red; after: Red } | null;
	/** Requests per minute, error rate (0..1) and p95 (ms), each with the baseline's band. */
	charts: { requests: MetricSeries; errorRate: MetricSeries; p95: MetricSeries; bucketSec: number } | null;
	endpoints: ChangedRow[];
	dependencies: ChangedRow[];
	errors: ErrorChange[];
	patterns: PatternChange[];
	logs: LogRow[];
	infra: { hosts: HostStat[]; instancesBefore: number; instancesAfter: number; newInstances: number; goneInstances: number; places: string[] };
	changes: ChangeItem[];
	traces: { slowest: TraceRef[]; failing: TraceRef[] };
	causes: LikelyCause[];
	/** The parts that could not be read (or that the caller may not see: logs). */
	partial: string[];
};

export type SignalFacts = { type: ProblemSignalType; title: string; node: string; severity: ProblemSeverity; startedAt: number; lastAt: number; value: number | null };

export type MetricInvestigation = {
	kind: "metric";
	signal: SignalFacts;
	/** A behavior signal key (latency_p95, request_rate, …) or error_rate for an error-rate jump. */
	metric: string;
	/** spike | drop | drift | new_pattern for an anomaly; jump for an error-rate jump. */
	change: string;
	service: string | null;
	/** Its own page, only when Engineering owns it. */
	link: string | null;
	windows: { chart: Period; before: Period; spike: Period };
	series: MetricSeries;
	threshold: number | null;
	expected: number | null;
	observed: number | null;
	endpoints: ChangedRow[];
	patterns: PatternChange[];
	traces: { slowest: TraceRef[]; failing: TraceRef[] };
	logs: LogRow[];
	partial: string[];
};

export type AlertInvestigation = {
	kind: "alert";
	signal: SignalFacts;
	alert: {
		kind: string;
		status: string;
		value: number | null;
		occurrences: number;
		firedAt: number;
		lastSeenAt: number;
		resolvedAt: number | null;
		rule: { name: string; type: string; condition: { key: string; value: string }[] } | null;
		attributes: { key: string; value: string }[];
		/** Its own page, only when Engineering owns it. */
		link: string | null;
	} | null;
	service: string | null;
	window: Period;
	traces: { slowest: TraceRef[]; failing: TraceRef[] };
	logs: LogRow[];
	partial: string[];
};

/** A record another workspace owns (a security detection, a WAF or RASP alert): what was seen, when, how often, where. Nothing more. */
export type OwnedElsewhere = { kind: "elsewhere"; signal: SignalFacts; service: string | null; count: number; firstSeen: number; lastSeen: number };

export type SignalInvestigation = { kind: "signal"; signal: SignalFacts; service: string | null; link: string | null; window: Period; traces: { slowest: TraceRef[]; failing: TraceRef[] }; partial: string[] };

export type Investigation = RootInvestigation | MetricInvestigation | AlertInvestigation | OwnedElsewhere | SignalInvestigation;

// ---------------------------------------------------------------- deltas

const ratio = (a: number, b: number) => (b > 0 ? a / b : 0);

export function statOf(calls: number, errors: number, latency: { p50: number | null; p95: number | null; p99: number | null }): Stat {
	return { calls, errors, errorRate: ratio(errors, calls), ...latency };
}

/**
 * Rows present before or after, with their change, the biggest impact first:
 * the latency added (p95 after − before, when it rose) times the calls after,
 * plus each extra failure (error rate rise × calls after) weighed as one
 * second of added latency.
 */
export function changedRows(before: Map<string, Stat>, after: Map<string, Stat>, meta: (key: string) => Pick<ChangedRow, "name" | "kind" | "target"> = (k) => ({ name: k })): ChangedRow[] {
	const keys = new Set([...before.keys(), ...after.keys()]);
	const rows: ChangedRow[] = [];
	for (const key of keys) {
		const b = before.get(key) ?? null;
		const a = after.get(key) ?? null;
		const p95Delta = a?.p95 != null && b?.p95 != null ? a.p95 - b.p95 : null;
		const errorRateDelta = (a?.errorRate ?? 0) - (b?.errorRate ?? 0);
		const calls = a?.calls ?? 0;
		const impact = calls * Math.max(0, p95Delta ?? 0) + calls * Math.max(0, errorRateDelta) * 1000;
		rows.push({ ...meta(key), before: b, after: a, p95Delta, errorRateDelta, isNew: !b && !!a, impact });
	}
	return rows.sort((x, y) => y.impact - x.impact || (y.after?.calls ?? 0) - (x.after?.calls ?? 0) || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
}

/**
 * The baseline's band for a series: its points before `split`, mean ± two
 * standard deviations (never below zero). Null with fewer than three points.
 */
export function bandOf(points: SeriesPoint[], split: number): Band | null {
	const base = points.filter((p) => p.at < split && Number.isFinite(p.value)).map((p) => p.value);
	if (base.length < 3) return null;
	const mean = base.reduce((s, v) => s + v, 0) / base.length;
	const sd = Math.sqrt(base.reduce((s, v) => s + (v - mean) ** 2, 0) / base.length);
	return { expected: mean, low: Math.max(0, mean - 2 * sd), high: mean + 2 * sd };
}

// ---------------------------------------------------------------- why

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** How far a row regressed, 0..1: a p95 three times higher, or 20 points more errors, is the most. */
export function regressionOf(row: ChangedRow): number {
	const a = row.after;
	if (!a || a.calls < 10) return 0;
	const b = row.before;
	const latencyUp = b?.p95 && a.p95 != null && a.p95 >= b.p95 * 1.5 && a.p95 - b.p95 >= 20 ? (a.p95 / b.p95 - 1) / 3 : 0;
	const errorsUp = row.errorRateDelta >= 0.05 ? row.errorRateDelta * 5 : 0;
	return clamp01(Math.max(latencyUp, errorsUp));
}

const KIND_ORDER: CauseKind[] = ["change", "dependency", "new_error", "endpoint", "traffic", "infra", "restart", "log_pattern"];

export type CauseInput = {
	red: { before: Red; after: Red } | null;
	endpoints: ChangedRow[];
	dependencies: ChangedRow[];
	errors: ErrorChange[];
	patterns: PatternChange[];
	hosts: HostStat[];
	newInstances: number;
	goneInstances: number;
	changes: ChangeItem[];
};

/**
 * The likely causes, strongest first (at most INVESTIGATION_LIMITS.causes).
 * Each kind's strength, 0..1:
 *
 *   change       a release, flag or setting change from 60 min before the
 *                start to 2 min after: 0.6, + 0.3 × (1 − minutes before / 60),
 *                + 0.1 when it names the root; × 0.7 when the root's own
 *                numbers barely moved (errors up < 2 points and p95 up < 20%)
 *   dependency   a database or host the root calls that regressed
 *                (regressionOf): 0.35 + 0.5 × regression
 *   new_error    an error type not seen in the baseline, 3 times or more:
 *                0.3 + 0.5 × its share of the window's errors
 *   endpoint     an operation of the root that regressed: 0.25 + 0.45 × regression
 *   traffic      requests per minute up 1.5× or more: 0.3 + 0.4 × ((× − 1.5) / 2.5)
 *   infra        a host's CPU or memory at 85% or more: 0.3 + 0.4 × ((v − 0.85) / 0.15)
 *   restart      new instances started while others stopped: 0.4
 *   log_pattern  a warning or error pattern not seen in the baseline, 5 times
 *                or more: 0.25 + 0.35 × its share of the window's patterns
 *
 * Ties go to the kind order above, then the subject's name.
 */
export function rankCauses(input: CauseInput): LikelyCause[] {
	const out: LikelyCause[] = [];
	const red = input.red;
	const moved = !red || red.after.errorRate - red.before.errorRate >= 0.02 || (red.before.p95 != null && red.after.p95 != null && red.after.p95 >= red.before.p95 * 1.2);
	const seen = new Set<string>();
	for (const c of input.changes) {
		if (c.minutesBefore < -2 || c.minutesBefore > 60) continue;
		const key = `${c.kind}:${c.label}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const strength = (0.6 + 0.3 * (1 - Math.max(0, c.minutesBefore) / 60) + (c.sameEntity ? 0.1 : 0)) * (moved ? 1 : 0.7);
		out.push({ kind: "change", strength, section: "changes", change: c });
	}
	for (const row of input.dependencies.slice(0, 20)) {
		const r = regressionOf(row);
		if (r > 0) out.push({ kind: "dependency", strength: 0.35 + 0.5 * r, section: "dependencies", row });
	}
	const totalErrors = input.errors.reduce((n, e) => n + e.after, 0);
	for (const e of input.errors) {
		if (e.isNew && e.after >= 3) out.push({ kind: "new_error", strength: 0.3 + 0.5 * clamp01(ratio(e.after, totalErrors)), section: "errors", error: e, share: ratio(e.after, totalErrors) });
	}
	for (const row of input.endpoints.slice(0, 20)) {
		const r = regressionOf(row);
		if (r > 0) out.push({ kind: "endpoint", strength: 0.25 + 0.45 * r, section: "endpoints", row });
	}
	if (red && red.before.perMinute > 0) {
		const factor = red.after.perMinute / red.before.perMinute;
		if (factor >= 1.5) out.push({ kind: "traffic", strength: 0.3 + 0.4 * clamp01((factor - 1.5) / 2.5), section: "red", before: red.before.perMinute, after: red.after.perMinute, factor });
	}
	for (const h of input.hosts) {
		for (const metric of ["cpu", "memory"] as const) {
			const v = h[metric];
			if (v != null && v >= 0.85) out.push({ kind: "infra", strength: 0.3 + 0.4 * clamp01((v - 0.85) / 0.15), section: "infra", entity: h.entity, metric, value: v });
		}
	}
	if (input.newInstances > 0 && input.goneInstances > 0) out.push({ kind: "restart", strength: 0.4, section: "infra", newInstances: input.newInstances, goneInstances: input.goneInstances });
	const totalPatterns = input.patterns.reduce((n, p) => n + p.after, 0);
	for (const p of input.patterns) {
		if (p.isNew && p.after >= 5) out.push({ kind: "log_pattern", strength: 0.25 + 0.35 * clamp01(ratio(p.after, totalPatterns)), section: "logs", pattern: p });
	}
	const subject = (c: LikelyCause) =>
		c.kind === "change" ? c.change.label : c.kind === "dependency" || c.kind === "endpoint" ? c.row.name : c.kind === "new_error" ? c.error.type : c.kind === "infra" ? c.entity : c.kind === "log_pattern" ? c.pattern.template : "";
	return out
		.map((c) => ({ ...c, strength: Math.round(clamp01(c.strength) * 1000) / 1000 }))
		.sort((a, b) => b.strength - a.strength || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || (subject(a) < subject(b) ? -1 : subject(a) > subject(b) ? 1 : 0))
		.slice(0, INVESTIGATION_LIMITS.causes);
}

/** The endpoint the investigation route answers on. */
export const investigationUrl = (problemId: string, event: string) => `/api/telemetry/problems/${encodeURIComponent(problemId)}/investigation?event=${encodeURIComponent(event)}`;
