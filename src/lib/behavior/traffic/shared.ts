// SHIELD: behavior learning — the client-safe vocabulary of the traffic
// learning engine: subjects, facets, the limits that bound every model, and
// the shapes the routes and the provider answer with. Pure; no server imports.
//
// The engine learns what is normal for each *subject* (an app, a route, a
// client network, an AI agent, a kind of client) from compact aggregates of
// its traffic, predicts what comes next with calibrated intervals (or says it
// is still learning), scores each window against what it learned, and
// discovers recurring behaviors people can label. See learn.ts for the run.

/** What a profile is about. */
/** host_process: one program on one host (its outbound destinations), learned from the host agent's heartbeats (lib/platform/host-agent/outbound.ts). */
export const SUBJECT_KINDS = ["app", "route", "client", "agent", "client_type", "host_process"] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];
export const isSubjectKind = (v: unknown): v is SubjectKind => typeof v === "string" && (SUBJECT_KINDS as readonly string[]).includes(v);

/**
 * Where a subject's observations come from. Apps and routes the apps report
 * themselves are learned from the hourly span rollups; what crosses Edge from
 * Edge's request spans; agents from their own spans. A subject never mixes
 * sources: an app seen at Edge and in its own telemetry is two subjects.
 */
export const SUBJECT_SOURCES = ["rollup", "edge", "agents", "host"] as const;
export type SubjectSource = (typeof SUBJECT_SOURCES)[number];

/** The categorical things a profile keeps a distribution of. */
export const FACETS = ["status", "method", "country", "asn", "client_type", "route", "network", "tool", "model", "destination"] as const;
export type Facet = (typeof FACETS)[number];

/** The engine's window: one scoring step. Ten minutes, the behavior engine's bucket. */
export const WINDOW_MINUTES = 10;
export const WINDOW_MS = WINDOW_MINUTES * 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const HOURS_PER_WEEK = 168;

/**
 * Every bound in one place. A model is a few kilobytes whatever the traffic:
 * distributions keep their heaviest values, transitions their busiest states,
 * and an environment keeps a fixed number of subjects (the quietest and
 * longest-unseen go first).
 */
export const MODEL_LIMITS = {
	/** Values kept per facet; the rest fold into "_other". */
	facetValues: 12,
	/** Transition states kept per model, and next-states per state. */
	transitionStates: 24,
	transitionsPerState: 6,
	/** Normalized residuals kept for conformal intervals. */
	residuals: 64,
	/** Recent windows kept for the predicted-versus-actual chart: a day. */
	recentWindows: 144,
	/** A slot's running mean forgets at least this fast (observations). */
	slotMemory: 24,
	/** Bytes a stored model may take; larger ones are trimmed. */
	modelBytes: 24_000,
	/** Subjects one environment keeps, per kind. */
	subjectsPerKind: { app: 100, route: 400, client: 600, agent: 100, client_type: 20, host_process: 2000 } as Record<SubjectKind, number>,
	/** Values kept for a host process's destinations: a program talks to more places than a facet's usual dozen. */
	destinationValues: 128,
	/** Anomalies and behaviors one environment keeps. */
	anomalies: 2000,
	patterns: 300,
	/** Keys are cut to this length. */
	keyLength: 256,
} as const;

/**
 * When a subject has learned enough. Predictions and anomaly scores abstain
 * below these — the answer is "still learning", never a guess.
 */
export const LEARNING = {
	/** Days of history for a fully learned week. */
	targetDays: 7,
	/** Days before volume anomalies are raised at all. */
	minDaysForAnomalies: 2,
	/** Observations in a slot (or its hour of day) before it predicts. */
	minSlotObservations: 3,
	/** Windows before the flat fallback predicts. */
	minWindowsForFlat: 36,
	/** Residuals before intervals are calibrated enough to show. */
	minResiduals: 20,
	/** Events before a distribution can call a value new. */
	minEventsForNovelty: 200,
	/** Transitions out of a state before next-step predictions are shown. */
	minTransitions: 20,
	/** Nominal interval coverage. */
	coverage: 0.9,
} as const;

export const ANOMALY_SEVERITIES = ["info", "warning", "critical"] as const;
export type AnomalySeverity = (typeof ANOMALY_SEVERITIES)[number];
export const ANOMALY_SEVERITY_RANK: Record<AnomalySeverity, number> = { info: 0, warning: 1, critical: 2 };

export const ANOMALY_STATUSES = ["open", "expected", "investigating", "blocked", "resolved"] as const;
export type AnomalyStatus = (typeof ANOMALY_STATUSES)[number];
export const isAnomalyStatus = (v: unknown): v is AnomalyStatus => typeof v === "string" && (ANOMALY_STATUSES as readonly string[]).includes(v);
/** What a person may set from the view. "blocked" is set by the block action only. */
export const ANOMALY_TRIAGE = ["expected", "investigating", "resolved", "open"] as const;
export type AnomalyTriage = (typeof ANOMALY_TRIAGE)[number];
export const isAnomalyTriage = (v: unknown): v is AnomalyTriage => typeof v === "string" && (ANOMALY_TRIAGE as readonly string[]).includes(v);

export const FACTOR_KINDS = ["volume_spike", "volume_drop", "new_network", "new_country", "new_client_type", "status_shift", "new_route", "unusual_sequence", "new_tool", "new_destination"] as const;
export type FactorKind = (typeof FACTOR_KINDS)[number];

/** One reason a window looked unusual: numbers and the value concerned, never request contents. */
export type AnomalyFactor = {
	kind: FactorKind;
	/** 0..1: how much this factor alone says "unusual". */
	weight: number;
	observed?: number;
	expected?: number;
	/** observed ÷ expected for volume. */
	ratio?: number;
	/** The value concerned: a network, a country, a route, a sequence "a → b". */
	value?: string;
	/** For a share: the share now and the share learned. */
	share?: number;
	learnedShare?: number;
};

/** Which profile and evidence a score came from (MemMesh provenance). */
export type AnomalyProvenance = {
	profileId: string | null;
	/** The profile's state when it scored: windows learned, days, the slot used. */
	windowsLearned: number;
	daysLearned: number;
	baseline: PredictionBasis | null;
	/** The read windows the evidence came from (event time, ms). */
	windowStart: number;
	windowEnd: number;
	source: SubjectSource;
	/** Feedback that shaped the confidence: windows people marked expected or confirmed. */
	confirmed: number;
	dismissed: number;
};

export type PredictionBasis = "seasonal" | "hour_of_day" | "flat";

export type AbstainReason = "thin_history" | "uncalibrated" | "no_transitions" | "unknown_subject";

export type VolumePrediction =
	| { status: "ready"; at: number; windowMinutes: number; expected: number; low: number; high: number; basis: PredictionBasis; coverage: number; calibratedCoverage: number; residuals: number }
	| { status: "abstained"; at: number; reason: AbstainReason };

export type RoutePrediction = { status: "ready"; from: string; next: { route: string; probability: number }[]; transitions: number } | { status: "abstained"; from: string; reason: AbstainReason };

export type LearningStatus = {
	phase: "learning" | "ready";
	daysLearned: number;
	targetDays: number;
	windows: number;
	firstSeenAt: string | null;
	lastSeenAt: string | null;
};

export type SubjectView = {
	id: string;
	kind: SubjectKind;
	key: string;
	source: SubjectSource;
	/** For display: the app and route of a route, the network of a client. */
	app: string;
	label: string;
	learning: LearningStatus;
	prediction: VolumePrediction;
	/** Recent windows: [start ms, actual, expected or -1, low or -1, high or -1]. */
	recent: [number, number, number, number, number][];
	/** Requests (or invocations) an hour, learned, per hour of week (UTC, Sunday 00:00 first). */
	hourOfWeek: number[];
	distributions: Partial<Record<Facet, { value: string; share: number }[]>>;
	nextRoutes: { from: string; next: { route: string; probability: number }[] }[];
	learnedAt: string;
};

export type AnomalyView = {
	id: string;
	subjectKind: SubjectKind;
	subjectKey: string;
	app: string;
	label: string;
	windowStart: string;
	windowEnd: string;
	detectedAt: string;
	score: number;
	confidence: number;
	severity: AnomalySeverity;
	status: AnomalyStatus;
	factors: AnomalyFactor[];
	provenance: AnomalyProvenance;
	/** The client network a block would act on, when there is one. */
	blockTarget: string | null;
	protect: ProtectRecord | null;
};

export type ProtectRecord = {
	ruleId: string;
	outcome: string;
	action: string;
	reason: string | null;
	responseActionId: string | null;
};

export const PATTERN_KINDS = ["schedule", "sequence", "source", "toolchain"] as const;
export type PatternKind = (typeof PATTERN_KINDS)[number];
export const PATTERN_LABELS = ["unlabeled", "expected", "unexpected"] as const;
export type PatternLabel = (typeof PATTERN_LABELS)[number];
export const isPatternLabel = (v: unknown): v is PatternLabel => typeof v === "string" && (PATTERN_LABELS as readonly string[]).includes(v);

export type PatternDetail =
	| { kind: "schedule"; fromHour: number; toHour: number; share: number; days: number }
	| { kind: "sequence"; steps: string[]; probability: number; transitions: number }
	| { kind: "source"; facet: Facet; value: string; share: number }
	| { kind: "toolchain"; steps: string[]; probability: number; transitions: number };

export type PatternView = {
	id: string;
	kind: PatternKind;
	subjectKind: SubjectKind;
	subjectKey: string;
	app: string;
	label: string;
	detail: PatternDetail;
	support: number;
	confidence: number;
	reliability: number;
	tag: PatternLabel;
	/** When the behavior held (event time) and when the engine learned it (record time). */
	validFrom: string;
	validTo: string | null;
	learnedAt: string;
	labeledAt: string | null;
};

export type RunStatus = {
	at: string | null;
	sources: Partial<Record<SubjectSource, { status: "ok" | "partial" | "skipped" | "unavailable"; reason?: string; at: string }>>;
};

export type LearnedOverview = {
	generatedAt: string;
	enabled: boolean;
	canManage: boolean;
	run: RunStatus;
	learning: { subjects: number; ready: number; daysLearned: number; targetDays: number };
	anomalies: AnomalyView[];
	subjects: SubjectView[];
	patterns: PatternView[];
	protect: ProtectView;
};

export const PROTECT_SUBJECTS = ["client", "route"] as const;
export type ProtectSubject = (typeof PROTECT_SUBJECTS)[number];
export const PROTECT_MODES = ["off", "monitor", "challenge", "block"] as const;
export type ProtectMode = (typeof PROTECT_MODES)[number];
export const PROTECT_CONFIDENCE = { min: 0.8, max: 0.99, default: 0.9 } as const;

export type ProtectView = {
	mode: ProtectMode;
	minConfidence: number;
	/** The organisation let anomaly rules act (challenge, block) by themselves. Off: they only record. */
	autoAct: boolean;
	ruleId: string | null;
};

/** A subject in words: "payments-api /export" for a route, the app for an app, the network for a client. */
export function subjectLabel(kind: SubjectKind, key: string, app: string): string {
	const parts = key.split("|");
	if (kind === "route") return parts.length >= 3 ? `${parts[1]} ${parts.slice(2).join("|")}` : key;
	if (kind === "app") return parts.length >= 2 ? parts.slice(1).join("|") : app || key;
	if (kind === "agent") return app || key;
	if (kind === "host_process") return parts.length >= 2 ? `${parts.slice(1).join("|")} on ${app || parts[0]}` : key;
	return key;
}
