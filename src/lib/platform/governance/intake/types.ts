// SHIELD: AI intake — the shapes.
//
// The front door to the AI inventory: someone asks to use an AI tool, model,
// MCP server or agent, or vendor; a reviewer (intake.manage) asks for more
// information, approves it with conditions and an expiry, or rejects it with
// a reason. One request belongs to one environment (database config). The
// decision takes effect through the inventory's own decision code and, for a
// model, the approved-model list the AI proxy enforces (effects.ts).
//
// Kept free of server imports so the screens can use it too.

import { AI_GUARD_KINDS, type AiGuardKind } from "@/lib/platform/collector/ai-guard";
import type { AssetType, RiskRating } from "@/lib/platform/governance/inventory/types";
// SHIELD: EU AI Act Art. 5 — the prohibited-practice screening every request answers.
import type { ProhibitedScreening } from "@/lib/platform/governance/eu-ai-act/types";

/** What may be asked for: the inventory's asset types, without API keys (a key is issued, not requested). */
export const INTAKE_ASSET_TYPES = ["tool", "model", "mcp_server", "agent", "vendor", "application"] as const satisfies readonly AssetType[];
export type IntakeAssetType = (typeof INTAKE_ASSET_TYPES)[number];

/** Kinds of sensitive data a request may say it involves: the data-protection policy's own kinds. */
export const INTAKE_DATA_CATEGORIES = AI_GUARD_KINDS;
export type IntakeDataCategory = AiGuardKind;

export const INTAKE_STATUSES = ["submitted", "in_review", "more_info", "approved", "rejected", "withdrawn"] as const;
export type IntakeStatus = (typeof INTAKE_STATUSES)[number];

/** Nothing more happens to a request in these. */
export const FINAL_STATUSES: readonly IntakeStatus[] = ["approved", "rejected", "withdrawn"];
/** Waiting for a reviewer. */
export const AWAITING_REVIEW: readonly IntakeStatus[] = ["submitted", "in_review"];
/** Not yet decided: waiting for a reviewer or for the requester. */
export const OPEN_STATUSES: readonly IntakeStatus[] = ["submitted", "in_review", "more_info"];

/** Steps a reviewer takes. */
export const REVIEW_ACTIONS = ["start_review", "request_info", "approve", "reject"] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];
/** Steps the requester takes. */
export const REQUESTER_ACTIONS = ["respond", "withdraw", "update"] as const;
export type RequesterAction = (typeof REQUESTER_ACTIONS)[number];
export type IntakeAction = ReviewAction | RequesterAction;
export type IntakeEventAction = IntakeAction | "submit";

export const INTAKE_LIMITS = {
	name: 120,
	vendor: 64,
	purpose: 500,
	useCase: 200,
	users: 300,
	justification: 1000,
	question: 500,
	answer: 1000,
	owner: 200,
	conditions: 1000,
	reason: 1000,
	/** A rejection says why in at least this many characters. */
	reasonMin: 10,
	dataCategories: AI_GUARD_KINDS.length,
	/** Requested duration, in days. */
	daysMin: 1,
	daysMax: 366,
	daysDefault: 90,
	/** How far ahead an approval may be set to lapse (the inventory's own limit is longer). */
	expiryMaxDays: 2 * 366,
	/** Rows one list returns. */
	list: 2000,
	/** A request waiting longer than this for a decision is a gap in the intake check. */
	reviewTargetDays: 14,
	/** The expiring alert is raised this many days before an approval lapses. */
	expiringWithinDays: 14,
} as const;

/** What a decision changed, as codes: never text. */
export type IntakeEffectKind = "inventory" | "approved_models" | "risk";
export type IntakeEffectOutcome = "applied" | "unchanged" | "skipped" | "failed";
export type IntakeEffect = { kind: IntakeEffectKind; outcome: IntakeEffectOutcome; code: string };

export type IntakeEvent = {
	id: string;
	action: IntakeEventAction;
	fromStatus: IntakeStatus | null;
	toStatus: IntakeStatus;
	changed: string[];
	actorUserId: string | null;
	at: string;
};

export type IntakeView = {
	id: string;
	requesterUserId: string;
	assetType: IntakeAssetType;
	assetKey: string | null;
	name: string;
	vendor: string;
	purpose: string;
	useCase: string;
	dataCategories: IntakeDataCategory[];
	users: string;
	justification: string;
	requestedDays: number;
	status: IntakeStatus;
	infoQuestion: string;
	infoAnswer: string;
	riskRating: RiskRating | null;
	owner: string;
	conditions: string;
	decisionExpiresAt: string | null;
	rejectionReason: string;
	reviewerUserId: string | null;
	decidedAt: string | null;
	effects: IntakeEffect[];
	riskId: string | null;
	/** SHIELD: EU AI Act Art. 5 — the answers, and the practices flagged; absent on a request from before screening. */
	prohibitedScreening?: ProhibitedScreening;
	createdAt: string;
	updatedAt: string;
	/** Approved, and its approval has lapsed. */
	expired: boolean;
	/** Waiting for a reviewer longer than the review target. */
	reviewOverdue: boolean;
};

export type IntakeDetail = IntakeView & { events: IntakeEvent[] };

export type IntakeSummary = {
	total: number;
	awaitingReview: number;
	moreInfo: number;
	approved: number;
	rejected: number;
	withdrawn: number;
	reviewOverdue: number;
	/** Approved, lapsing within INTAKE_LIMITS.expiringWithinDays. */
	expiringSoon: number;
};

/**
 * What Shield360 already observed about the asset a request names: counts,
 * never names. Null fields could not be read, or there is no asset to read.
 */
export type IntakeRiskView = {
	assetKey: string | null;
	/** SHIELD: the asset's name in the inventory, for display; null when the inventory does not know it. */
	assetName?: string | null;
	/** The inventory knows the asset. */
	known: boolean;
	/** Seen in use in the inventory's lookback. */
	inUse: boolean;
	lookbackDays: number;
	people: number;
	machines: number;
	firstSeen: string | null;
	lastSeen: string | null;
	/** The register's status: approved, not approved, rejected, … */
	status: string | null;
	/** What the approved-model list says about it. */
	approval: string | null;
	policyEnabled: boolean;
	/** Events in the last 30 days that were not allowed through, by category. */
	sensitiveDataEvents: number;
	injectionEvents: number;
	unapprovedModelEvents: number;
	/** Issues found on the vendor's keys (stale, unowned, …), for a vendor or its assets. */
	keyIssues: number;
	/** The inventory's risk score, 0–100, and its band. */
	score: number | null;
	scoreLevel: RiskRating | null;
	/** The rating offered to the reviewer, and why (codes). */
	suggestedRating: RiskRating;
	reasons: string[];
	/** Inputs that could not be read; the view is built without them. */
	unavailable: string[];
};

const has = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);
export const isIntakeStatus = (value: unknown): value is IntakeStatus => has(INTAKE_STATUSES, value);
export const isIntakeAssetType = (value: unknown): value is IntakeAssetType => has(INTAKE_ASSET_TYPES, value);
export const isIntakeDataCategory = (value: unknown): value is IntakeDataCategory => has(INTAKE_DATA_CATEGORIES, value);
export const isReviewAction = (value: unknown): value is ReviewAction => has(REVIEW_ACTIONS, value);
export const isRequesterAction = (value: unknown): value is RequesterAction => has(REQUESTER_ACTIONS, value);

/** Request ids are cuids; anything else is refused before a query is made. */
const ID = /^[a-z0-9]{20,40}$/;
export const isIntakeId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

/** The page of a request. */
export const INTAKE_PAGE = "/compliance/ai-requests";
export const intakeHref = (id: string) => `${INTAKE_PAGE}?request=${encodeURIComponent(id)}`;
/** SHIELD: EU AI Act Art. 5 — the request with its screening questions open ("Answer screening"). */
export const intakeScreeningHref = (id: string) => `${intakeHref(id)}&screening=1`;
/** SHIELD: EU AI Act Art. 5 — whether a request was screened, and with what outcome. */
export type ScreeningState = "clear" | "flagged" | "missing";
export const screeningStateOf = (screening: ProhibitedScreening | null | undefined): ScreeningState => (!screening ? "missing" : screening.flagged.length ? "flagged" : "clear");
/**
 * SHIELD: EU AI Act Art. 5 — whether `userId` may answer this request's
 * screening now: it is theirs, it has none, and it is still open (in review
 * too, where its other details are locked), so a held request never needs a
 * reviewer's step to be unblocked.
 */
export function mayAnswerScreening(request: Pick<IntakeView, "status" | "requesterUserId" | "prohibitedScreening">, userId: string | null | undefined): boolean {
	return !!userId && request.requesterUserId === userId && !request.prohibitedScreening && OPEN_STATUSES.includes(request.status);
}
/** The submit form, pre-filled from an inventory asset. */
export const intakeRequestHref = (asset: { key: string; type: string; name: string; vendor?: string }) =>
	`${INTAKE_PAGE}?new=1&key=${encodeURIComponent(asset.key)}&type=${encodeURIComponent(asset.type)}&name=${encodeURIComponent(asset.name)}${asset.vendor ? `&vendor=${encodeURIComponent(asset.vendor)}` : ""}`;

/** Inventory statuses an asset can be asked about from the inventory: not approved, unknown, rejected or lapsed. */
export const REQUESTABLE_STATUSES = ["not_approved", "not_covered", "under_review", "rejected"] as const;

/** SHIELD: what a step recorded that the timeline never lists: who and when are on the step itself. */
export const INTAKE_INTERNAL_FIELDS = ["reviewerUserId", "decidedAt", "status", "updatedAt", "updatedByUserId", "requesterUserId"] as const;
/** Fields a step clears rather than sets (approving clears an old rejection reason): not listed as changed. */
const CLEARED_BY: Record<string, readonly string[]> = { approve: ["rejectionReason"], reject: ["conditions", "decisionExpiresAt"], request_info: ["infoAnswer"] };

/**
 * The fields a step changed, as labels, for the timeline: internal fields and
 * fields the step only cleared are left out, and a field without a label is
 * never shown by its raw key.
 */
export function shownChangedFields(action: string, changed: string[], labels: Record<string, string>): string[] {
	const hidden = new Set<string>([...INTAKE_INTERNAL_FIELDS, ...(CLEARED_BY[action] ?? [])]);
	return Array.from(new Set(changed.filter((field) => !hidden.has(field) && labels[field]).map((field) => labels[field])));
}
