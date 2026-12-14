// SHIELD: change control — what is shared between the server and the
// screens: the shapes of the organisation's change-control settings, a
// pending change and a policy version, and the pure rules over them (is a
// freeze in force for this person, is a comment needed). No database, no
// server-only imports.
//
// Checkmk's "Activate changes" model, plus the four-eyes step it lacks: when
// approval is required a save becomes a pending change, and a second person
// with the approve permission applies it — only while the live config is
// still the one the change was made against.

// SHIELD: policy targeting — enforcement_target is one directory group's or one person's settings.
// SHIELD: feature flags — feature_flag is one flag of one environment; feature_flag_segment one of its segments.
// SHIELD: security rules engine — security_rules is one environment's whole rule set.
export const CHANGE_TARGET_TYPES = ["enforcement_policy", "enforcement_override", "enforcement_target", "detection_rule", "feature_flag", "feature_flag_segment", "security_rules"] as const;
export type ChangeTargetType = (typeof CHANGE_TARGET_TYPES)[number];
export const isChangeTargetType = (v: unknown): v is ChangeTargetType => typeof v === "string" && (CHANGE_TARGET_TYPES as readonly string[]).includes(v);

export const CHANGE_OPERATIONS = ["update", "create", "delete", "revert"] as const;
export type ChangeOperation = (typeof CHANGE_OPERATIONS)[number];

export const CHANGE_STATUSES = ["pending", "approved", "applied", "rejected", "withdrawn", "stale"] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];
export const isChangeStatus = (v: unknown): v is ChangeStatus => typeof v === "string" && (CHANGE_STATUSES as readonly string[]).includes(v);

export const COMMENT_MODES = ["off", "optional", "required"] as const;
export type CommentMode = (typeof COMMENT_MODES)[number];
export const isCommentMode = (v: unknown): v is CommentMode => typeof v === "string" && (COMMENT_MODES as readonly string[]).includes(v);

export const CHANGE_LIMITS = {
	maxComment: 1000,
	maxFreezeReason: 500,
	maxExceptionUsers: 50,
	maxDiffEntries: 200,
	maxDiffValue: 500,
	listed: 100,
	versionsShown: 50,
} as const;

/** The request body field a change's comment travels in, beside the change itself. */
export const CHANGE_COMMENT_FIELD = "changeComment";

export type FreezeSettings = {
	enabled: boolean;
	startsAt: string | null;
	endsAt: string | null;
	reason: string;
	exceptionUserIds: string[];
};

export type ChangeControlSettings = {
	requireApproval: boolean;
	commentMode: CommentMode;
	freeze: FreezeSettings;
	updatedAt: string | null;
};

export const DEFAULT_CHANGE_CONTROL: ChangeControlSettings = Object.freeze({
	requireApproval: false,
	commentMode: "off",
	freeze: Object.freeze({ enabled: false, startsAt: null, endsAt: null, reason: "", exceptionUserIds: [] as string[] }) as FreezeSettings,
	updatedAt: null,
}) as ChangeControlSettings;

/** One changed value. `redacted` when either side looked like a secret: neither side is shown. */
export type DiffEntry = {
	path: string;
	before: string | null;
	after: string | null;
	redacted?: boolean;
};

export type PendingChangeView = {
	id: string;
	targetType: ChangeTargetType;
	targetId: string;
	operation: ChangeOperation;
	title: string;
	projectId: string | null;
	databaseConfigId: string | null;
	status: ChangeStatus;
	diff: DiffEntry[];
	author: string | null;
	authorUserId: string;
	comment: string;
	decidedBy: string | null;
	decidedAt: string | null;
	decisionComment: string;
	appliedAt: string | null;
	createdAt: string;
	/** Presentation only: whether the caller may approve/reject it, or withdraw it. The routes check again. */
	canDecide: boolean;
	canWithdraw: boolean;
};

export type PolicyVersionView = {
	id: string;
	version: number;
	change: string;
	source: string;
	comment: string;
	changedBy: string | null;
	approvedBy: string | null;
	revertedFromVersion: number | null;
	createdAt: string;
	/** What changed from the version before it. */
	diff: DiffEntry[];
	current: boolean;
};

/** Whether the freeze stops changes at `now`, whoever makes them. */
export function freezeInForce(freeze: FreezeSettings, now: Date = new Date()): boolean {
	if (!freeze.enabled) return false;
	const t = now.getTime();
	const starts = freeze.startsAt ? Date.parse(freeze.startsAt) : NaN;
	const ends = freeze.endsAt ? Date.parse(freeze.endsAt) : NaN;
	if (!Number.isNaN(starts) && t < starts) return false;
	if (!Number.isNaN(ends) && t >= ends) return false;
	return true;
}

/** Whether the freeze stops this person now: in force, and they are not one of its exceptions. */
export function freezeStops(freeze: FreezeSettings, userId: string | null | undefined, now: Date = new Date()): boolean {
	if (!freezeInForce(freeze, now)) return false;
	return !(userId && freeze.exceptionUserIds.includes(userId));
}

/**
 * The comment a change carries, or the problem with it: too long, or missing
 * when the organisation requires one. With comments off a comment sent anyway
 * is kept (it costs nothing and helps the record).
 */
export function checkComment(raw: unknown, mode: CommentMode): { ok: true; comment: string } | { ok: false; error: "too_long" | "required" | "invalid" } {
	if (raw !== undefined && raw !== null && typeof raw !== "string") return { ok: false, error: "invalid" };
	const comment = typeof raw === "string" ? raw.trim() : "";
	if (comment.length > CHANGE_LIMITS.maxComment) return { ok: false, error: "too_long" };
	if (mode === "required" && !comment) return { ok: false, error: "required" };
	return { ok: true, comment };
}
