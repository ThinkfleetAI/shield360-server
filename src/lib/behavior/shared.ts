// SHIELD: behavior engine — the client-safe vocabulary: signals, finding
// kinds, statuses and the shapes the routes answer with. Pure; no server
// imports. See docs/behavior-engine.md for the design.

/** One 10-minute bucket is the engine's unit of time. */
export const BUCKET_MINUTES = 10;
export const BUCKET_MS = BUCKET_MINUTES * 60_000;

export type BehaviorCategory = "observability" | "security";

/**
 * What a signal measures and how it is judged.
 *
 *   kind     count: missing buckets are zero; ratio and level: missing is unknown
 *   drops    whether a fall below normal is itself a problem (traffic stopping)
 *   minDelta an absolute change smaller than this is never an anomaly, however
 *            unusual (1 error where there were 0 is not news)
 *   minBase  the volume a ratio or level needs in its bucket to be judged
 *   ceiling  a level that is a problem whatever the history (a prediction
 *            warns before it is reached)
 */
export type SignalSpec = {
	key: BehaviorSignal;
	category: BehaviorCategory;
	/** The read it comes from: a count is zero only in buckets that read answered completely. */
	source: BehaviorSource;
	kind: "count" | "ratio" | "level";
	drops: boolean;
	minDelta: number;
	/** The signal whose value must reach minBase for this one to be judged. */
	baseSignal?: BehaviorSignal;
	minBase?: number;
	ceiling?: number;
	/** Whether a rising trend toward the ceiling or upper band is worth predicting. */
	predict: boolean;
};

/** The reads signals come from. A bucket is complete for a source when its read answered without hitting a row cap. */
export const BEHAVIOR_SOURCES = ["spans", "logs", "security"] as const;
export type BehaviorSource = (typeof BEHAVIOR_SOURCES)[number];

export const BEHAVIOR_SIGNALS = [
	"request_rate",
	"error_rate",
	"latency_p50",
	"latency_p95",
	"log_volume",
	"error_log_rate",
	"system_error_rate",
	"ai_tokens",
	"ai_spend",
	"rasp_events",
	"iast_new",
] as const;
export type BehaviorSignal = (typeof BEHAVIOR_SIGNALS)[number];
export const isBehaviorSignal = (v: unknown): v is BehaviorSignal => typeof v === "string" && (BEHAVIOR_SIGNALS as readonly string[]).includes(v);

export const SIGNAL_SPECS: Record<BehaviorSignal, SignalSpec> = {
	// Requests per bucket.
	request_rate: { key: "request_rate", source: "spans", category: "observability", kind: "count", drops: true, minDelta: 20, predict: false },
	// Share of requests that failed, 0..1.
	error_rate: { key: "error_rate", source: "spans", category: "observability", kind: "ratio", drops: false, minDelta: 0.02, baseSignal: "request_rate", minBase: 20, ceiling: 0.05, predict: true },
	// Milliseconds.
	latency_p50: { key: "latency_p50", source: "spans", category: "observability", kind: "level", drops: false, minDelta: 50, baseSignal: "request_rate", minBase: 20, predict: false },
	latency_p95: { key: "latency_p95", source: "spans", category: "observability", kind: "level", drops: false, minDelta: 100, baseSignal: "request_rate", minBase: 20, predict: true },
	// Log records per bucket, and those at ERROR or above.
	log_volume: { key: "log_volume", source: "logs", category: "observability", kind: "count", drops: true, minDelta: 50, predict: false },
	error_log_rate: { key: "error_log_rate", source: "logs", category: "observability", kind: "count", drops: false, minDelta: 10, predict: true },
	// SHIELD: system logs — the share of a host's or workload's system logs
	// (journal, containers, files, syslog, Event Log) at ERROR or above, 0..1.
	// Their volume and error count are log_volume and error_log_rate, under
	// the host or workload (sql.ts, LOG_ENTITY).
	system_error_rate: { key: "system_error_rate", source: "logs", category: "observability", kind: "ratio", drops: false, minDelta: 0.05, baseSignal: "log_volume", minBase: 50, predict: false },
	// AI tokens and estimated spend (USD) per bucket.
	ai_tokens: { key: "ai_tokens", source: "spans", category: "observability", kind: "count", drops: false, minDelta: 10_000, predict: false },
	ai_spend: { key: "ai_spend", source: "spans", category: "observability", kind: "count", drops: false, minDelta: 0.5, predict: true },
	// Runtime protection events per bucket (dimension: attack type) and new IAST findings.
	rasp_events: { key: "rasp_events", source: "security", category: "security", kind: "count", drops: false, minDelta: 5, predict: false },
	iast_new: { key: "iast_new", source: "security", category: "security", kind: "count", drops: false, minDelta: 1, predict: false },
};

export const BEHAVIOR_FINDING_KINDS = ["spike", "drop", "drift", "prediction", "new_pattern"] as const;
export type BehaviorFindingKind = (typeof BEHAVIOR_FINDING_KINDS)[number];

export const BEHAVIOR_SEVERITIES = ["info", "warning", "critical"] as const;
export type BehaviorSeverity = (typeof BEHAVIOR_SEVERITIES)[number];
export const isBehaviorSeverity = (v: unknown): v is BehaviorSeverity => typeof v === "string" && (BEHAVIOR_SEVERITIES as readonly string[]).includes(v);
export const SEVERITY_RANK: Record<BehaviorSeverity, number> = { info: 0, warning: 1, critical: 2 };

export const BEHAVIOR_STATUSES = ["open", "acknowledged", "resolved"] as const;
export type BehaviorStatus = (typeof BEHAVIOR_STATUSES)[number];
export const isBehaviorStatus = (v: unknown): v is BehaviorStatus => typeof v === "string" && (BEHAVIOR_STATUSES as readonly string[]).includes(v);

export const CHANGE_KINDS = ["flag", "deploy", "config"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** A change the engine may blame: a flag turned on, a new release, a settings change. */
export type CorrelatedChange = {
	kind: ChangeKind;
	/** A short, non-secret label: the flag key and what changed, the release, the audit action. */
	label: string;
	at: string;
	/** Minutes from the change to the anomaly's start. */
	minutesBefore: number;
	/** Whether the change named the same app. */
	sameEntity: boolean;
};

/** What a finding carries as evidence: numbers and masked text only. */
export type BehaviorEvidence = {
	/** The baseline's center and robust spread, and which history it came from. */
	expected?: number;
	spread?: number;
	baselineKind?: BaselineKind;
	baselinePoints?: number;
	score?: number;
	/** The last few bucket values, oldest first, for a sparkline. */
	recent?: number[];
	/** Predictions: the level it is heading for and when. */
	threshold?: number;
	etaMinutes?: number;
	slopePerHour?: number;
	/** New log patterns: the masked template and how often it appeared in the sample. */
	template?: string;
	occurrences?: number;
	correlatedChange?: CorrelatedChange | null;
};

export type BaselineKind = "seasonal" | "hourly" | "rolling";

export type BehaviorFindingView = {
	id: string;
	databaseConfigId: string;
	kind: BehaviorFindingKind;
	category: BehaviorCategory;
	signal: BehaviorSignal | "log_pattern";
	entity: string;
	dimension: string;
	severity: BehaviorSeverity;
	status: BehaviorStatus;
	value: number;
	evidence: BehaviorEvidence;
	occurrences: number;
	firstSeenAt: string;
	lastSeenAt: string;
	statusChangedAt: string | null;
};

export type BehaviorSettingsView = {
	enabled: boolean;
	alertMinSeverity: BehaviorSeverity | "off";
	cooldownMinutes: number;
	sensitivity: BehaviorSensitivity;
	predictionHorizonMinutes: number;
};

export const BEHAVIOR_SENSITIVITIES = ["low", "normal", "high"] as const;
export type BehaviorSensitivity = (typeof BEHAVIOR_SENSITIVITIES)[number];

/** Robust z-scores that make a warning and a critical finding, by sensitivity. */
export const SENSITIVITY_Z: Record<BehaviorSensitivity, { warning: number; critical: number }> = {
	low: { warning: 6, critical: 10 },
	normal: { warning: 4, critical: 8 },
	high: { warning: 3, critical: 6 },
};

export const DEFAULT_BEHAVIOR_SETTINGS: BehaviorSettingsView = {
	enabled: true,
	alertMinSeverity: "critical",
	cooldownMinutes: 60,
	sensitivity: "normal",
	predictionHorizonMinutes: 60,
};

export const SETTINGS_LIMITS = {
	cooldownMinutes: { min: 10, max: 24 * 60 },
	predictionHorizonMinutes: { min: 10, max: 6 * 60 },
} as const;

/** The command view's per-project summary. */
export type CommandBehaviorItem = BehaviorFindingView & { projectId: string; projectName: string; environment: string };
export type CommandBehavior = {
	generatedAt: string;
	items: CommandBehaviorItem[];
	truncated: boolean;
	/** Whether the caller may see behavior findings in at least one project. */
	visible: boolean;
	projects: { projectId: string; projectName: string; environments: number; status: "ok" | "unavailable"; partial: boolean; restricted: string[] }[];
};
