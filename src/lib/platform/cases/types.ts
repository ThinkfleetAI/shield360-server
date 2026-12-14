// SHIELD: security cases and the review queue — the shapes.
//
// A case is something a person works: one or more violations, data-protection
// events, detections or analyst stories, gathered under one title with an
// assignee, a severity, a status and an SLA due date, the evidence linked to
// it, comments, and every step taken (who and when). A case can be escalated
// to a corrective-action finding (governance/findings) where the problem is a
// control's, not one person's.
//
// The review queue is a reviewer's inbox: items sampled from the
// organisation's AI interactions by a sampling policy, and the open cases
// assigned to them (or nobody), most urgent first. A review records an
// outcome — compliant, violation, false positive — which feeds the tuning
// statistics of the policy that raised it.
//
// People are pseudonymised throughout: a case or item keeps a keyed hash of
// who it is about and the name sealed (encrypted). Screens show "Person 3f9a1c"
// until someone allowed to reveal identities reveals it, which is recorded in
// the audit log.
//
// Kept free of server imports so the screens can use it too.

export const CASE_STATUSES = ["new", "investigating", "escalated", "resolved", "dismissed"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
/** Statuses a case is finished in: nothing is due. */
export const CLOSED_CASE_STATUSES: readonly CaseStatus[] = ["resolved", "dismissed"];

export const CASE_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type CaseSeverity = (typeof CASE_SEVERITIES)[number];

// Sources are pluggable. Every source, evidence kind and review source is a
// plain text column (security_cases.source, security_case_evidence.kind,
// review_items.source), never a database enum, so a new one — say
// `answer_report`, a person reporting an AI answer from the Office add-in or
// Copilot — needs no migration. To add one:
//   1. add it to CASE_SOURCES and EVIDENCE_KINDS (and REVIEW_SOURCES if its
//      reports should be sampled into the review queue);
//   2. give it labels in messages/en.ts (CASE_SOURCE_LABELS,
//      CASE_EVIDENCE_KIND_LABELS);
//   3. in records.ts resolveEvidence, read the record from its own store in
//      the same environment (ids and codes only, never content) and seal who
//      it is about; or call createCases / openCaseForDetection-style from the
//      producer with the evidence already resolved;
//   4. map the evidence kind to the case source in records.ts SOURCE_OF.
export const CASE_SOURCES = ["manual", "violation", "data_protection", "detection", "story", "review", "insider_template"] as const;
export type CaseSource = (typeof CASE_SOURCES)[number];

export const DISMISS_REASONS = ["false_positive", "benign", "duplicate", "not_actionable", "other"] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

export const CASE_ACTIONS = ["start", "escalate", "resolve", "dismiss", "reopen"] as const;
export type CaseAction = (typeof CASE_ACTIONS)[number];
/** What a timeline entry records. */
export type CaseEventAction = CaseAction | "create" | "update" | "assign" | "comment" | "evidence" | "reveal" | "sla_breach" | "finding" | "ai_investigation" | "ai_attack_story";

export const EVIDENCE_KINDS = ["violation", "data_protection", "detection", "story", "review_item"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const SUBJECT_TYPES = ["person", "machine"] as const;
export type SubjectType = (typeof SUBJECT_TYPES)[number];

export const CASE_LIMITS = {
	title: 160,
	description: 2000,
	resolution: 2000,
	comment: 2000,
	subject: 200,
	evidencePerRequest: 50,
	evidencePerCase: 500,
	/** Cases one bulk request may open (one per person). */
	casesPerRequest: 25,
	factString: 120,
	factKinds: 10,
	ref: 200,
	list: 1000,
	/** How far ahead an SLA due date may be set, in days. */
	slaMaxDays: 180,
} as const;

/** Hours to resolve, by severity, when the case does not set its own due date. */
export const SLA_HOURS: Readonly<Record<CaseSeverity, number>> = Object.freeze({ critical: 24, high: 72, medium: 7 * 24, low: 14 * 24 });

/** What a severity weighs in the queue's risk ordering. */
export const SEVERITY_RISK: Readonly<Record<CaseSeverity, number>> = Object.freeze({ critical: 90, high: 70, medium: 40, low: 20 });

/** Structured facts about one piece of evidence. Never content: no prompt, value or snippet. */
export type EvidenceFacts = {
	category?: string;
	outcome?: string;
	channel?: string;
	tool?: string;
	severity?: string;
	policyName?: string;
	rule?: string;
	count?: number;
	kinds?: string[];
};

export type CaseEvidenceView = {
	id: string;
	kind: EvidenceKind;
	ref: string;
	occurredAt: string | null;
	facts: EvidenceFacts;
	addedByUserId: string | null;
	createdAt: string;
};

export type CaseEventView = {
	id: string;
	action: CaseEventAction;
	fromStatus: CaseStatus | null;
	toStatus: CaseStatus | null;
	changed: string[];
	/** A comment's text; empty for every other step. */
	body: string;
	actorUserId: string | null;
	at: string;
};

export type CaseView = {
	id: string;
	title: string;
	description: string;
	severity: CaseSeverity;
	status: CaseStatus;
	dismissReason: DismissReason | null;
	resolution: string;
	source: CaseSource;
	assigneeUserId: string | null;
	slaDueAt: string;
	/** Not closed, and past its SLA due date. */
	breached: boolean;
	subjectType: SubjectType | null;
	/** The pseudonym: "3f9a1c". Never the name. */
	subjectAlias: string | null;
	riskScore: number;
	detectionRuleId: string | null;
	templateKey: string | null;
	findingId: string | null;
	evidenceCount: number;
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
	closedAt: string | null;
};

export type CaseDetail = CaseView & { evidence: CaseEvidenceView[]; events: CaseEventView[] };

export type CasesSummary = {
	total: number;
	open: number;
	unassigned: number;
	breached: number;
	escalated: number;
	bySeverity: Record<CaseSeverity, number>;
};

/** Which forms the screens offer. Every change checks its own permission on the server. */
export type CaseFlags = { canManage: boolean; canReview: boolean; canReveal: boolean; canConfigure: boolean; canRaiseFinding: boolean; canReadContent: boolean };

// ---------------------------------------------------------------- review queue

export const REVIEW_SOURCES = ["interactions", "guard_decisions"] as const;
export type ReviewSource = (typeof REVIEW_SOURCES)[number];

export const REVIEW_OUTCOMES = ["compliant", "violation", "false_positive"] as const;
export type ReviewOutcome = (typeof REVIEW_OUTCOMES)[number];

export const REVIEW_LIMITS = {
	name: 120,
	note: 1000,
	/** Sampling rate, per ten thousand events: 1 is 0.01 %, 10000 is all of them. */
	rateMin: 1,
	rateMax: 10_000,
	perRunMin: 1,
	perRunMax: 200,
	slaHoursMin: 1,
	slaHoursMax: 30 * 24,
	filterValue: 120,
	policiesPerConfig: 50,
	/** How far back one sampling run reads. */
	windowHours: 24,
	/** Content shown to a reviewer, per field. */
	contentChars: 4000,
	contentFields: 6,
	queue: 200,
	statsDays: 90,
} as const;

/** What a sampling policy narrows to. Every field is optional; the source decides which apply. */
export type SamplingFilters = { model?: string; service?: string; category?: string; outcome?: string; tool?: string };

export type SamplingPolicyView = {
	id: string;
	name: string;
	enabled: boolean;
	source: ReviewSource;
	ratePerTenThousand: number;
	maxPerRun: number;
	slaHours: number;
	filters: SamplingFilters;
	lastRunAt: string | null;
	nextRunAt: string | null;
	createdAt: string;
	updatedAt: string;
};

export type ReviewItemFacts = {
	model?: string;
	service?: string;
	tool?: string;
	category?: string;
	outcome?: string;
	kinds?: string[];
	inputTokens?: number;
	outputTokens?: number;
};

export type ReviewItemView = {
	id: string;
	policyId: string | null;
	source: ReviewSource;
	ref: string;
	occurredAt: string;
	subjectType: SubjectType | null;
	subjectAlias: string | null;
	facts: ReviewItemFacts;
	/** The organisation stored content when this was sampled; a reviewer allowed to read requests may open it. */
	contentStored: boolean;
	riskScore: number;
	dueAt: string;
	breached: boolean;
	status: "pending" | "reviewed";
	outcome: ReviewOutcome | null;
	note: string;
	reviewerUserId: string | null;
	reviewedAt: string | null;
	caseId: string | null;
};

/** One entry of the reviewer inbox: a sampled item, or a case. */
export type QueueEntry =
	| { type: "review"; id: string; title: string; severity: CaseSeverity; riskScore: number; dueAt: string; breached: boolean; subjectAlias: string | null; item: ReviewItemView }
	| { type: "case"; id: string; title: string; severity: CaseSeverity; riskScore: number; dueAt: string; breached: boolean; subjectAlias: string | null; case: CaseView };

/** How reviews and dismissals came out for one policy or rule: what tuning reads. */
export type TuningRow = {
	/** sampling:<policy id> | detection:<rule id> | guard:<category> */
	key: string;
	kind: "sampling" | "detection" | "guard";
	label: string;
	reviewed: number;
	compliant: number;
	violation: number;
	falsePositive: number;
	/** falsePositive / reviewed, 0..1; null below the minimum to judge. */
	falsePositiveRate: number | null;
	/** What tuning suggests: loosen a noisy rule, tighten one that finds real problems, or nothing yet. */
	suggestion: "loosen" | "keep" | "tighten" | "insufficient";
};

export const TUNING_MIN_REVIEWED = 10;

/** An interaction's content as a reviewer sees it, or why it cannot be shown. */
export type ContentResult = { available: boolean; reason: "not_stored" | "not_interaction" | "not_found" | null; fields: { key: string; text: string }[] };

// ---------------------------------------------------------------- guards

const has = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);
export const isCaseStatus = (v: unknown): v is CaseStatus => has(CASE_STATUSES, v);
export const isCaseSeverity = (v: unknown): v is CaseSeverity => has(CASE_SEVERITIES, v);
export const isCaseAction = (v: unknown): v is CaseAction => has(CASE_ACTIONS, v);
export const isDismissReason = (v: unknown): v is DismissReason => has(DISMISS_REASONS, v);
export const isEvidenceKind = (v: unknown): v is EvidenceKind => has(EVIDENCE_KINDS, v);
export const isSubjectType = (v: unknown): v is SubjectType => has(SUBJECT_TYPES, v);
export const isReviewSource = (v: unknown): v is ReviewSource => has(REVIEW_SOURCES, v);
export const isReviewOutcome = (v: unknown): v is ReviewOutcome => has(REVIEW_OUTCOMES, v);

/** Record ids are cuids; anything else is refused before a query is made. */
const ID = /^[a-z0-9]{20,40}$/;
export const isRecordId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

/** The pseudonym shown for a subject: the first six characters of its keyed hash. */
export const aliasOf = (hash: string | null | undefined) => (hash ? hash.slice(0, 6) : null);

export const caseHref = (id: string) => `/cases?case=${encodeURIComponent(id)}`;
export const reviewHref = (id: string) => `/cases/review?item=${encodeURIComponent(id)}`;

/** Insider-risk detection templates are the detection templates whose key starts with this. */
export const INSIDER_TEMPLATE_PREFIX = "insider-";
export const isInsiderTemplate = (key: string | null | undefined) => !!key && key.startsWith(INSIDER_TEMPLATE_PREFIX);
