// SHIELD: feature flags — what the server and the screens share: the flag
// and version views, the limits the server holds a flag to beyond the
// engine's own checks, and the change kinds a version records. No database,
// no server-only imports.

import type { Condition, FlagType, Rule, Serve, Variation } from "./engine";

export type { Condition, FlagType, Rule, Serve, Variation };

/** Limits the server applies on top of the engine's validation (lengths are the server's to count). */
export const FLAG_LIMITS = {
	nameLength: 120,
	descriptionLength: 500,
	/** A text variation value, a condition value or a variation name. */
	valueLength: 500,
	/** One JSON variation, as UTF-8. */
	jsonValueBytes: 8192,
	appNameLength: 128,
	flagsPerEnvironment: 500,
	versionsShown: 50,
} as const;

export const FLAG_CHANGES = ["created", "updated", "enabled", "disabled", "archived", "restored", "reverted"] as const;
export type FlagChange = (typeof FLAG_CHANGES)[number];

/** What a flag is, as it is saved and versioned (everything but its salt, which never changes). */
export type FlagFields = {
	key: string;
	name: string;
	description: string;
	type: FlagType;
	variations: Variation[];
	offVariation: string;
	on: boolean;
	rules: Rule[];
	fallthrough: Serve;
	archived: boolean;
	appName: string | null;
};

export type FlagView = FlagFields & {
	id: string;
	version: number;
	createdAt: string;
	updatedAt: string;
};

export type FlagVersionView = {
	version: number;
	change: string;
	comment: string;
	changedBy: string | null;
	approvedBy: string | null;
	createdAt: string;
	snapshot: Partial<FlagFields>;
};

export type FlagList = { flags: FlagView[]; canManage: boolean };
export type FlagDetail = { flag: FlagView; versions: FlagVersionView[]; canManage: boolean };

/** Rollout weights are in thousandths of a percent: 100,000 is everyone. */
export const WEIGHT_SCALE = 1000;
export const percentOf = (weight: number) => weight / WEIGHT_SCALE;
export const weightOf = (percent: number) => Math.round(percent * WEIGHT_SCALE);

// ------------------------------------------------------------- segments

export const SEGMENT_LIMITS = { perEnvironment: 200 } as const;

export type SegmentFields = { key: string; name: string; description: string; conditions: Condition[] };
export type SegmentView = SegmentFields & {
	id: string;
	version: number;
	/** Keys of the flags whose rules name it. */
	usedBy: string[];
	createdAt: string;
	updatedAt: string;
};
export type SegmentList = { segments: SegmentView[]; canManage: boolean };

// ------------------------------------------------- automatic flag changes

/**
 * What a scheduled step or an automation does to a flag:
 *   serve    — the fallthrough serves one variation (with `everyone`, the rules are cleared too)
 *   rollout  — the fallthrough rolls out by these weights (out of 100,000)
 *   on / off — switches the flag on or off
 */
export type FlagAction =
	| { kind: "serve"; variation: string; everyone?: boolean }
	| { kind: "rollout"; weights: { variation: string; weight: number }[] }
	| { kind: "on" }
	| { kind: "off" };
export const FLAG_ACTION_KINDS = ["serve", "rollout", "on", "off"] as const;

/** How an automatic change ended: written, waiting for approval, stopped by a freeze, nothing to change, or refused. */
export const AUTOMATIC_OUTCOMES = ["applied", "pending", "frozen", "unchanged", "failed"] as const;
export type AutomaticOutcome = (typeof AUTOMATIC_OUTCOMES)[number];

export const SCHEDULE_LIMITS = { steps: 20, perFlag: 10, horizonDays: 366 } as const;
export const SCHEDULE_STEP_STATUSES = ["scheduled", "applied", "pending", "unchanged", "failed", "cancelled"] as const;
export type ScheduleStepStatus = (typeof SCHEDULE_STEP_STATUSES)[number];
export type ScheduleStep = {
	at: string;
	action: FlagAction;
	status: ScheduleStepStatus;
	appliedAt?: string;
	version?: number;
	pendingChangeId?: string;
	/** Why it has not run yet (a freeze) or why it failed. */
	note?: string;
};
export type ScheduleView = {
	id: string;
	flagId: string;
	flagKey: string;
	name: string;
	status: "active" | "completed" | "cancelled";
	steps: ScheduleStep[];
	nextRunAt: string | null;
	createdBy: string | null;
	createdAt: string;
};

export const AUTOMATION_TRIGGERS = ["budget", "detection"] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];
export type AutomationView = {
	id: string;
	flagId: string;
	flagKey: string;
	name: string;
	triggerType: AutomationTrigger;
	budgetId: string | null;
	budgetName: string | null;
	threshold: number | null;
	detectionRuleId: string | null;
	detectionRuleName: string | null;
	action: FlagAction;
	enabled: boolean;
	cooldownMinutes: number;
	lastFiredAt: string | null;
	lastOutcome: AutomaticOutcome | null;
	createdBy: string | null;
	createdAt: string;
};

// ------------------------------------------------- variants and experiments

export const VARIANT_RANGES = ["24h", "7d", "30d"] as const;
export type VariantRange = (typeof VARIANT_RANGES)[number];

/** One variation's numbers over a window: from the spans of traces that carry shield360.flag.<key>. */
export type VariantMetrics = {
	variation: string;
	traces: number;
	calls: number;
	costPerCall: number | null;
	latencyP50Ms: number | null;
	latencyP95Ms: number | null;
	errorRate: number | null;
	evaluations: number;
	evalPassRate: number | null;
	evalMeanScore: number | null;
};
export type VariantReport = { flagKey: string; range: VariantRange; from: string; to: string; variants: VariantMetrics[]; evaluationsAvailable: boolean };

export const EXPERIMENT_METRIC_KINDS = ["conversion_evaluation", "conversion_attribute", "cost", "latency", "error_rate", "attribute"] as const;
export type ExperimentMetricKind = (typeof EXPERIMENT_METRIC_KINDS)[number];
export type ExperimentMetric = {
	kind: ExperimentMetricKind;
	/** conversion_evaluation: the evaluation whose pass counts as a conversion; empty for any. */
	evaluation?: string;
	/** conversion_attribute / attribute: the span attribute. */
	attribute?: string;
	/** conversion_attribute: the value that counts as a conversion. */
	value?: string;
	/** Which way is better. */
	direction: "increase" | "decrease";
};
export const isRateMetric = (kind: ExperimentMetricKind) => kind === "conversion_evaluation" || kind === "conversion_attribute" || kind === "error_rate";
export const EXPERIMENT_LIMITS = { perFlag: 10, minSampleFloor: 30, minSampleDefault: 100, maxDays: 90, hypothesisLength: 500 } as const;

export type ExperimentView = {
	id: string;
	flagId: string;
	flagKey: string;
	name: string;
	hypothesis: string;
	metric: ExperimentMetric;
	controlVariation: string;
	minSample: number;
	status: "running" | "stopped";
	startedAt: string;
	stoppedAt: string | null;
	createdBy: string | null;
};

/** One variation in an experiment's result. */
export type ExperimentArm = {
	variation: string;
	n: number;
	/** The rate (0..1) or the mean. */
	estimate: number | null;
	ci: [number, number] | null;
	/** Against the control; null for the control itself and while data is insufficient. */
	difference: number | null;
	differenceCi: [number, number] | null;
	pValue: number | null;
	significant: boolean;
	better: boolean | null;
	sufficient: boolean;
};
export type ExperimentResult = {
	experiment: ExperimentView;
	test: "two_proportion_z" | "welch_t";
	alpha: number;
	from: string;
	to: string;
	arms: ExperimentArm[];
	/** Every arm has at least minSample (and, for rates, 5 successes and 5 failures). */
	sufficient: boolean;
};
