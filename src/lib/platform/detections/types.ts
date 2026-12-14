import type { RuleConditionOperator } from "@/types/rule-engine";

// SHIELD: detection rules — the shapes, kept free of server imports so the
// rule-engine screens can use them too.
//
// A match rule (the rule engine as it was) answers "does this one request
// match?". A detection rule answers a question over time, about one of the
// signals in the catalogue (signals.ts):
//
//   threshold    an aggregate over a window, per group, against a value
//   baseline     the same aggregate against that group's own history
//   sequence     A then B by the same subject within a time
//   first_seen   a value never seen before in the lookback
//   absence      something that reported stopped reporting

export const DETECTION_KINDS = ["threshold", "baseline", "sequence", "first_seen", "absence"] as const;
export type DetectionKind = (typeof DETECTION_KINDS)[number];

/** What a group is: who or what the aggregate is counted per. */
// SHIELD: security per app — `app` is an app's service.name, on the signals that carry one.
// SHIELD: runtime protection — `attack`, `sink` and `decision` on RASP events.
// SHIELD: detections from logs — `address`, a client's network address from app and system logs.
export const DIMENSIONS = ["person", "machine", "agent", "model", "tool", "vendor", "project", "session", "domain", "call", "key", "asset", "app", "attack", "sink", "decision", "address"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/**
 * Dimensions whose values identify a person or what they work on. An alert
 * never carries these values, only a keyed hash of them, as the guard and
 * inventory alerts never name people; the rule's page shows them to those
 * allowed to read it.
 */
export const PERSONAL_DIMENSIONS: readonly Dimension[] = ["person", "machine", "session", "call", "key", "address"];

// SHIELD: security per app — avg and p95 of a measure: an error rate (the mean
// of a 0/1 measure), a p95 latency, a cost per call.
export const AGGREGATES = ["count", "sum", "distinct", "rate", "avg", "p95"] as const;
export type AggregateFn = (typeof AGGREGATES)[number];

/** The aggregates that read a measure. */
export const MEASURED_AGGREGATES: readonly AggregateFn[] = ["sum", "avg", "p95"];
export const isMeasured = (fn: AggregateFn) => MEASURED_AGGREGATES.includes(fn);

export const COMPARATORS = ["gt", "gte", "lt", "lte"] as const;
export type Comparator = (typeof COMPARATORS)[number];

export const BASELINE_METHODS = ["zscore", "ratio"] as const;
export type BaselineMethod = (typeof BASELINE_METHODS)[number];

export const SEASONALITIES = ["none", "hour_of_week"] as const;
export type Seasonality = (typeof SEASONALITIES)[number];

export const DETECTION_SEVERITIES = ["info", "warning", "critical"] as const;
export type DetectionSeverity = (typeof DETECTION_SEVERITIES)[number];

export const PREVIEW_RANGES = { "24h": 24 * 60, "7d": 7 * 24 * 60, "30d": 30 * 24 * 60 } as const;
export type PreviewRange = keyof typeof PREVIEW_RANGES;

export type FieldType = "string" | "number" | "boolean";

export type Filter = { field: string; operator: RuleConditionOperator; value: string };

/** count and rate count events; sum, avg and p95 read a measure; distinct counts a dimension's values. */
export type Aggregation = { fn: AggregateFn; measure?: string; dimension?: Dimension };

export type ThresholdDefinition = {
	kind: "threshold";
	signal: string;
	filters: Filter[];
	aggregate: Aggregation;
	groupBy: Dimension | null;
	comparator: Comparator;
	value: number;
	windowMinutes: number;
};

export type BaselineDefinition = {
	kind: "baseline";
	signal: string;
	filters: Filter[];
	aggregate: Aggregation;
	groupBy: Dimension | null;
	windowMinutes: number;
	/** How far back the group's own history goes. */
	historyDays: number;
	/** hour_of_week compares only with the same window in earlier weeks. */
	seasonality: Seasonality;
	method: BaselineMethod;
	/** The z-score, or the multiple of the mean, at which it fires. */
	threshold: number;
	/** Below this the current value never fires, whatever its history. */
	minVolume: number;
};

export type SequenceStep = { signal: string; filters: Filter[] };

export type SequenceDefinition = {
	kind: "sequence";
	/** Who must do both: the same person, machine, agent or session. */
	subject: Dimension;
	first: SequenceStep;
	then: SequenceStep;
	withinMinutes: number;
	windowMinutes: number;
	/**
	 * SHIELD: detections from logs — how many B must follow one A within the
	 * time (an error storm after a change, not one error). Absent means one.
	 */
	thenCount?: number;
};

export type FirstSeenDefinition = {
	kind: "first_seen";
	signal: string;
	filters: Filter[];
	/** The value that must be new: a model, a tool, a domain, a key. */
	field: Dimension;
	/** New for whom: null for the whole config, or per person, machine… */
	groupBy: Dimension | null;
	lookbackDays: number;
	windowMinutes: number;
};

export type AbsenceDefinition = {
	kind: "absence";
	signal: string;
	filters: Filter[];
	groupBy: Dimension | null;
	/** Silent for this long. */
	silentMinutes: number;
	/** Having reported at some point in this many days before going silent. */
	expectedDays: number;
};

export type DetectionDefinition =
	| ThresholdDefinition
	| BaselineDefinition
	| SequenceDefinition
	| FirstSeenDefinition
	| AbsenceDefinition;

export type DetectionActions = {
	/** Raise a detection.match alert for each match. */
	alert: boolean;
	/** Open or refresh an observed risk in the AI risk register, in this category. */
	risk: { enabled: boolean; category: string };
	/** Ask the AI analyst to investigate: carried on the alert as `investigate: true`. */
	investigate: boolean;
	/** SHIELD: security cases — open a case for each match (or add to the one still open for the same subject). */
	case?: boolean;
	/**
	 * SHIELD: agent containment — pull the kill switch of the gateway agent a
	 * match is about (contain.ts). Kept only when on; only for rules whose
	 * matches name a gateway agent identity (isContainable).
	 */
	contain?: boolean;
};

/** One part of what a match is about: "person: …", "model: …". */
export type MatchPart = { dimension: Dimension; value: string };

export type DetectionMatch = {
	/** Stable within a rule: what the cooldown and dedupe are keyed by. */
	groupKey: string;
	parts: MatchPart[];
	/** The aggregate, the pair count, or 1 for a first sighting or a silence. */
	value: number;
	/** What it was compared with, when there was one. */
	threshold?: number;
	baseline?: { mean: number; stddev: number; score: number };
	/** Events behind it. */
	count: number;
	firstAt: string | null;
	lastAt: string | null;
	windowStart: string;
	windowEnd: string;
};

/** The limits every query and run keeps to. */
export const LIMITS = {
	maxFilters: 10,
	maxValueLength: 500,
	maxRegexLength: 200,
	minWindowMinutes: 5,
	maxWindowMinutes: 7 * 24 * 60,
	maxHistoryDays: 30,
	/** Buckets of history one baseline may read per group. */
	maxHistoryBuckets: 2016,
	maxLookbackDays: 90,
	minSilentMinutes: 15,
	maxSilentMinutes: 7 * 24 * 60,
	maxExpectedDays: 30,
	maxWithinMinutes: 24 * 60,
	minScheduleMinutes: 5,
	maxScheduleMinutes: 24 * 60,
	maxCooldownMinutes: 7 * 24 * 60,
	/** Groups one evaluation returns, worst first. */
	maxGroups: 200,
	/** Rows a sequence step or a PostgreSQL signal reads. */
	maxEventRows: 5000,
	/** Rows a bucketed (threshold or baseline) query returns. */
	maxBucketRows: 100_000,
	/** Buckets a preview evaluates. */
	maxPreviewBuckets: 4000,
	maxNameLength: 120,
	maxDescriptionLength: 1000,
	maxRulesPerConfig: 200,
	/** SHIELD: detections from logs — the most B a sequence may ask for after one A: well inside what a step reads. */
	maxThenCount: 1000,
	maxSequenceAnchors: 200,
} as const;

export const isDimension = (v: unknown): v is Dimension => typeof v === "string" && (DIMENSIONS as readonly string[]).includes(v);
export const isKind = (v: unknown): v is DetectionKind => typeof v === "string" && (DETECTION_KINDS as readonly string[]).includes(v);
export const isSeverity = (v: unknown): v is DetectionSeverity => typeof v === "string" && (DETECTION_SEVERITIES as readonly string[]).includes(v);
export const isPersonal = (d: Dimension) => PERSONAL_DIMENSIONS.includes(d);

/**
 * SHIELD: agent containment — whether a definition's matches are about one
 * gateway agent identity: grouped by (or, for a sequence, done by) the agent
 * of signals whose agent dimension is an AgentIdentity id. A silence is never
 * contained: an agent that stopped calling is not one to cut off.
 */
export function isContainable(definition: DetectionDefinition, agentIdentitySignals: ReadonlySet<string>): boolean {
	switch (definition.kind) {
		case "threshold":
		case "baseline":
		case "first_seen":
			return definition.groupBy === "agent" && agentIdentitySignals.has(definition.signal);
		case "sequence":
			return definition.subject === "agent" && agentIdentitySignals.has(definition.first.signal) && agentIdentitySignals.has(definition.then.signal);
		case "absence":
			return false;
	}
}

/** The signals a definition reads. */
export function signalsOf(definition: DetectionDefinition): string[] {
	return definition.kind === "sequence" ? Array.from(new Set([definition.first.signal, definition.then.signal])) : [definition.signal];
}

/** How far back one evaluation reaches, in minutes: what a run reads. */
export function windowOf(definition: DetectionDefinition): number {
	return definition.kind === "absence" ? definition.silentMinutes : definition.windowMinutes;
}

/** A rule as the screens see it. */
export type DetectionRuleView = {
	id: string;
	name: string;
	description: string;
	kind: DetectionKind;
	severity: DetectionSeverity;
	enabled: boolean;
	definition: DetectionDefinition;
	actions: DetectionActions;
	scheduleMinutes: number;
	cooldownMinutes: number;
	templateKey: string | null;
	version: number;
	lastRunAt: string | null;
	nextRunAt: string | null;
	lastMatchAt: string | null;
	lastMatchCount: number;
	lastError: string | null;
	lastErrorAt: string | null;
	createdAt: string;
	updatedAt: string;
};

export type DetectionVersionView = {
	version: number;
	change: string;
	changedBy: string | null;
	createdAt: string;
	snapshot: Record<string, unknown>;
	/** SHIELD: change control — why it was changed, and who approved it. */
	comment?: string;
	approvedBy?: string | null;
};

export type PreviewResult = {
	range: PreviewRange;
	start: string;
	end: string;
	matches: DetectionMatch[];
	/** More matched than are shown. */
	truncated: boolean;
	/** Signals whose data is not there yet (no table), so nothing could match. */
	unavailable: string[];
};
