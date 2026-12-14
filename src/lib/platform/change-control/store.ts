import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { allowsOrganisationWide, type Principal } from "@/lib/rbac/permissions";
import { parseEnforcementSettings } from "@/lib/platform/collector/enforcement-settings";
import {
	applyEnvironmentOverridesIfUnchanged,
	applyOrganisationPolicyIfUnchanged,
	ensureOrganisationPolicy,
	environmentOf,
	syncLegacyColumns,
} from "@/lib/platform/collector/enforcement-store";
// SHIELD: policy targeting — a group's or a person's settings, approved.
import { applyTargetIfUnchanged, parseTargetId, resetTargetCache, scimGroupOf } from "@/lib/platform/collector/enforcement-target-store";
import { parseTargetSettings } from "@/lib/platform/collector/enforcement-targets";
import { changedPaths, storedDiff } from "./diff";
import { StaleChangeError, sha256 } from "./hash";
import { getChangeControl, frozenResponse } from "./settings";
import {
	CHANGE_LIMITS,
	type ChangeOperation,
	type ChangeStatus,
	type ChangeTargetType,
	type DiffEntry,
	type PendingChangeView,
	freezeStops,
	isChangeStatus,
	isChangeTargetType,
} from "./types";

// SHIELD: change control — pending changes: submitted instead of applied when
// the organisation requires approval, then approved (and applied, in one
// transaction), rejected with a reason, or withdrawn by their author.
//
// What is applied is the payload stored at submission — validated then with
// the same validators as a direct save, checked again here, and held to its
// hash — never anything from the approver's request. It is applied only
// while the live config still has the hash it was made against
// (compare-and-swap inside the transaction); otherwise the change is marked
// stale and the approver gets 409. The approver must be a person (not an API
// key), hold the approve permission across the organisation, and not be the
// author. Every lookup is by organisation as well as id: another
// organisation's change is not found, never read.

/** The permission to approve or reject a policy change. */
export const APPROVE_ACCESS = "policies.approve";

/** At most this many changes wait in one organisation: more is not a review queue anyone works through. */
const MAX_PENDING = 200;

export class ChangeControlError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code?: string
	) {
		super(message);
	}
}

export type PendingRow = {
	id: string;
	organisationId: string;
	projectId: string | null;
	databaseConfigId: string | null;
	targetType: string;
	targetId: string;
	operation: string;
	revertOfVersion: number | null;
	title: string;
	payload: string;
	payloadHash: string;
	baseHash: string;
	diff: unknown;
	authorUserId: string;
	comment: string;
	status: string;
	decidedByUserId: string | null;
	decidedAt: Date | null;
	decisionComment: string;
	appliedAt: Date | null;
	createdAt: Date;
};

const CHANGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isChangeId = (v: unknown): v is string => typeof v === "string" && CHANGE_ID.test(v);

// ------------------------------------------------------------------ submit

export type SubmitInput = {
	organisationId: string;
	projectId?: string | null;
	databaseConfigId?: string | null;
	targetType: ChangeTargetType;
	targetId: string;
	operation: ChangeOperation;
	revertOfVersion?: number | null;
	title: string;
	/** The exact text applied on approval. */
	payload: string;
	baseHash: string;
	diff: DiffEntry[];
	authorUserId: string;
	comment: string;
};

export async function submitChange(input: SubmitInput): Promise<PendingRow> {
	const m = getMessage();
	if (!input.diff.length) throw new ChangeControlError(m.CHANGE_NOTHING_TO_SUBMIT, 400, "no_change");
	const waiting = await prisma.pendingPolicyChange.count({ where: { organisationId: input.organisationId, status: "pending" } });
	if (waiting >= MAX_PENDING) throw new ChangeControlError(m.CHANGE_TOO_MANY_PENDING, 400, "too_many_pending");
	const row = (await prisma.pendingPolicyChange.create({
		data: {
			organisationId: input.organisationId,
			projectId: input.projectId ?? null,
			databaseConfigId: input.databaseConfigId ?? null,
			targetType: input.targetType,
			targetId: input.targetId,
			operation: input.operation,
			revertOfVersion: input.revertOfVersion ?? null,
			title: input.title.slice(0, 200),
			payload: input.payload,
			payloadHash: sha256(input.payload),
			baseHash: input.baseHash,
			diff: input.diff as object,
			authorUserId: input.authorUserId,
			comment: input.comment,
			status: "pending",
		},
	})) as PendingRow;
	await auditChange("policy-change.submit", row, { changes: changedPaths(input.diff), ...(input.revertOfVersion ? { revertOfVersion: input.revertOfVersion } : {}) });
	return row;
}

/** The answer to a save that became a pending change. */
export async function submittedResponse(row: PendingRow, viewer: Principal, extra: Record<string, unknown> = {}): Promise<Response> {
	const [view] = await viewsOf([row], viewer);
	return Response.json({ ...extra, submittedForApproval: true, pendingChange: view }, { status: 202 });
}

async function auditChange(action: string, row: PendingRow, metadata: Record<string, unknown> = {}) {
	await recordAuditEvent({
		action,
		category: "change",
		targetType: "pending_policy_change",
		targetId: row.id,
		metadata: {
			organisationId: row.organisationId,
			target: row.targetType,
			targetId: row.targetId || undefined,
			operation: row.operation,
			...(row.databaseConfigId ? { tenantId: row.databaseConfigId } : {}),
			...(row.projectId ? { projectId: row.projectId } : {}),
			// The comment itself stays on the change; the record says whether there was one.
			hasComment: !!row.comment,
			...metadata,
		},
	}).catch(() => undefined);
}

// ------------------------------------------------------------------- views

const canSeeDetectionChanges = (viewer: Principal) => allowsOrganisationWide(viewer, "collector.read");
// SHIELD: feature flags — flag changes are shown to those who may read flags.
const canSeeFlagChanges = (viewer: Principal) => allowsOrganisationWide(viewer, "flags.read");

/** The change target types hidden from this viewer. */
function hiddenTargets(viewer: Principal): string[] {
	// SHIELD: security rules engine — rule set changes are shown to those who may read detections (collector.read).
	return [...(canSeeDetectionChanges(viewer) ? [] : ["detection_rule", "security_rules"]), ...(canSeeFlagChanges(viewer) ? [] : ["feature_flag", "feature_flag_segment"])];
}
const canApprove = (viewer: Principal) => viewer.kind === "user" && allowsOrganisationWide(viewer, APPROVE_ACCESS);

export async function viewsOf(rows: PendingRow[], viewer: Principal): Promise<PendingChangeView[]> {
	const ids = Array.from(new Set(rows.flatMap((r) => [r.authorUserId, r.decidedByUserId]).filter((id): id is string => !!id)));
	const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
	const emails = new Map(users.map((u) => [u.id, u.email]));
	const approver = canApprove(viewer);
	return rows.map((r) => {
		const status: ChangeStatus = isChangeStatus(r.status) ? r.status : "pending";
		const pending = status === "pending";
		return {
			id: r.id,
			targetType: isChangeTargetType(r.targetType) ? r.targetType : "enforcement_policy",
			targetId: r.targetId,
			operation: (r.operation as ChangeOperation) || "update",
			title: r.title,
			projectId: r.projectId,
			databaseConfigId: r.databaseConfigId,
			status,
			diff: storedDiff(r.diff),
			author: emails.get(r.authorUserId) || null,
			authorUserId: r.authorUserId,
			comment: r.comment,
			decidedBy: (r.decidedByUserId && emails.get(r.decidedByUserId)) || null,
			decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
			decisionComment: r.decisionComment,
			appliedAt: r.appliedAt ? r.appliedAt.toISOString() : null,
			createdAt: r.createdAt.toISOString(),
			canDecide: pending && approver && r.authorUserId !== viewer.userId,
			canWithdraw: pending && r.authorUserId === viewer.userId,
		};
	});
}

/** Changes of the viewer's organisation, newest first. Detection-rule changes only for those who may read detection rules. */
export async function listChanges(viewer: Principal & { organisationId: string }, status: ChangeStatus | "all" = "pending"): Promise<PendingChangeView[]> {
	const rows = (await prisma.pendingPolicyChange.findMany({
		where: { organisationId: viewer.organisationId, ...(status === "all" ? {} : { status }) },
		orderBy: { createdAt: "desc" },
		take: CHANGE_LIMITS.listed,
	})) as PendingRow[];
	const hidden = hiddenTargets(viewer);
	const visible = rows.filter((r) => !hidden.includes(r.targetType));
	return viewsOf(visible, viewer);
}

export async function pendingCount(viewer: Principal & { organisationId: string }): Promise<number> {
	return prisma.pendingPolicyChange.count({
		where: {
			organisationId: viewer.organisationId,
			status: "pending",
			...(hiddenTargets(viewer).length ? { targetType: { notIn: hiddenTargets(viewer) } } : {}),
		},
	});
}

/** One change of the viewer's organisation; 404 for an id that is malformed, another organisation's, or hidden from them. */
export async function findChange(viewer: Principal & { organisationId: string }, id: string): Promise<PendingRow> {
	const m = getMessage();
	if (!isChangeId(id)) throw new ChangeControlError(m.CHANGE_NOT_FOUND, 404);
	const row = (await prisma.pendingPolicyChange.findFirst({ where: { id, organisationId: viewer.organisationId } })) as PendingRow | null;
	if (!row || hiddenTargets(viewer).includes(row.targetType)) throw new ChangeControlError(m.CHANGE_NOT_FOUND, 404);
	return row;
}

export async function getChange(viewer: Principal & { organisationId: string }, id: string): Promise<PendingChangeView> {
	const [view] = await viewsOf([await findChange(viewer, id)], viewer);
	return view;
}

// --------------------------------------------------------------- targets

export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export type Target = {
	/** Null when the stored payload still validates exactly as submitted; otherwise why it does not. */
	validate(row: PendingRow): Promise<string | null>;
	/** Inside the approval's transaction. StaleChangeError when the live config moved on. What it wrote, for `after`. */
	apply(tx: Tx, row: PendingRow, approverUserId: string): Promise<unknown>;
	/** After the transaction commits. */
	after(row: PendingRow, applied: unknown): Promise<void>;
};

const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};

/** Whether the payload is settings that validate and serialise back to exactly the stored text. */
function settingsPayloadValid(payload: string, complete: boolean): boolean {
	const parsed = parseEnforcementSettings(parseJson(payload), { complete });
	return parsed.ok && JSON.stringify(parsed.settings) === payload;
}

const versionMeta = (row: PendingRow, approverUserId: string) => ({
	source: "approval" as const,
	comment: row.comment,
	approvedByUserId: approverUserId,
	pendingChangeId: row.id,
	change: row.operation === "revert" ? ("reverted" as const) : ("updated" as const),
	revertedFromVersion: row.revertOfVersion,
});

const TARGETS: Record<ChangeTargetType, Target> = {
	enforcement_policy: {
		async validate(row) {
			if (row.targetId !== row.organisationId) return getMessage().CHANGE_NO_LONGER_VALID;
			return settingsPayloadValid(row.payload, true) ? null : getMessage().CHANGE_NO_LONGER_VALID;
		},
		async apply(tx, row, approverUserId) {
			await applyOrganisationPolicyIfUnchanged(tx, {
				organisationId: row.organisationId,
				payload: row.payload,
				baseHash: row.baseHash,
				userId: row.authorUserId,
				...versionMeta(row, approverUserId),
			});
		},
		async after(row) {
			await syncLegacyColumns(row.organisationId);
		},
	},
	enforcement_override: {
		async validate(row) {
			const env = await environmentOf(row.targetId);
			// The environment was deleted or moved: there is nothing left to apply it to.
			if (!env?.project || env.project.organisationId !== row.organisationId) throw new StaleChangeError();
			return settingsPayloadValid(row.payload, false) ? null : getMessage().CHANGE_NO_LONGER_VALID;
		},
		async apply(tx, row, approverUserId) {
			await applyEnvironmentOverridesIfUnchanged(tx, {
				organisationId: row.organisationId,
				databaseConfigId: row.targetId,
				payload: row.payload,
				baseHash: row.baseHash,
				userId: row.authorUserId,
				...versionMeta(row, approverUserId),
			});
		},
		async after(row) {
			await syncLegacyColumns(row.organisationId, row.targetId);
		},
	},
	enforcement_target: {
		async validate(row) {
			const target = parseTargetId(row.targetId);
			if (!target) return getMessage().CHANGE_NO_LONGER_VALID;
			// The group left the directory: there is nobody left to apply it to.
			if (target.kind === "group" && !(await scimGroupOf(row.organisationId, target.targetKey))) throw new StaleChangeError();
			const parsed = parseTargetSettings(parseJson(row.payload));
			return parsed.ok && JSON.stringify(parsed.settings) === row.payload ? null : getMessage().CHANGE_NO_LONGER_VALID;
		},
		async apply(tx, row, approverUserId) {
			const target = parseTargetId(row.targetId)!;
			await applyTargetIfUnchanged(tx, {
				organisationId: row.organisationId,
				...target,
				label: row.title,
				payload: row.payload,
				baseHash: row.baseHash,
				userId: row.authorUserId,
				...versionMeta(row, approverUserId),
			});
		},
		async after(row) {
			resetTargetCache(row.organisationId);
		},
	},
	// Loaded when used: the detection modules bring the session stack with them.
	detection_rule: {
		validate: async (row) => (await import("./detection-target")).detectionTarget.validate(row),
		apply: async (tx, row, approverUserId) => (await import("./detection-target")).detectionTarget.apply(tx, row, approverUserId),
		after: async (row, applied) => (await import("./detection-target")).detectionTarget.after(row, applied),
	},
	// SHIELD: feature flags — loaded when used, like detection rules.
	feature_flag: {
		validate: async (row) => (await import("./flag-target")).flagTarget.validate(row),
		apply: async (tx, row, approverUserId) => (await import("./flag-target")).flagTarget.apply(tx, row, approverUserId),
		after: async (row, applied) => (await import("./flag-target")).flagTarget.after(row, applied),
	},
	feature_flag_segment: {
		validate: async (row) => (await import("./segment-target")).segmentTarget.validate(row),
		apply: async (tx, row, approverUserId) => (await import("./segment-target")).segmentTarget.apply(tx, row, approverUserId),
		after: async (row, applied) => (await import("./segment-target")).segmentTarget.after(row, applied),
	},
	// SHIELD: security rules engine — loaded when used.
	security_rules: {
		validate: async (row) => (await import("./security-rules-target")).securityRulesTarget.validate(row),
		apply: async (tx, row, approverUserId) => (await import("./security-rules-target")).securityRulesTarget.apply(tx, row, approverUserId),
		after: async (row, applied) => (await import("./security-rules-target")).securityRulesTarget.after(row, applied),
	},
};

// --------------------------------------------------------------- decisions

type Viewer = Principal & { organisationId: string };

function decisionComment(raw: unknown, required: boolean): string {
	const m = getMessage();
	if (raw !== undefined && raw !== null && typeof raw !== "string") throw new ChangeControlError(m.MALFORMED_INPUTS, 400);
	const text = typeof raw === "string" ? raw.trim() : "";
	if (text.length > CHANGE_LIMITS.maxComment) throw new ChangeControlError(m.CHANGE_COMMENT_TOO_LONG, 400, "comment_too_long");
	if (required && !text) throw new ChangeControlError(m.CHANGE_REJECT_REASON_REQUIRED, 400, "reason_required");
	return text;
}

function assertDecider(viewer: Viewer, row: PendingRow) {
	const m = getMessage();
	if (viewer.kind !== "user") throw new ChangeControlError(m.CHANGE_APPROVER_MUST_BE_PERSON, 403, "not_a_person");
	if (!allowsOrganisationWide(viewer, APPROVE_ACCESS)) throw new ChangeControlError(m.CHANGE_APPROVE_FORBIDDEN, 403, "forbidden");
	if (row.authorUserId === viewer.userId) throw new ChangeControlError(m.CHANGE_SELF_APPROVAL, 403, "self_approval");
	if (row.status !== "pending") throw new ChangeControlError(m.CHANGE_ALREADY_DECIDED, 409, "already_decided");
}

async function markStale(row: PendingRow, viewer: Viewer) {
	const now = new Date();
	await prisma.pendingPolicyChange.updateMany({
		where: { id: row.id, organisationId: row.organisationId, status: "pending" },
		data: { status: "stale", decidedByUserId: viewer.userId, decidedAt: now },
	});
	await auditChange("policy-change.stale", row);
}

/**
 * Approves a pending change and applies it, in one transaction: the change
 * is claimed (pending → applied) and the payload written only while the live
 * config still has the change's base hash. A freeze that stops the approver
 * stops this too (423).
 */
export async function approveChange(viewer: Viewer, id: string, rawComment: unknown): Promise<Response> {
	const m = getMessage();
	const row = await findChange(viewer, id);
	assertDecider(viewer, row);
	const comment = decisionComment(rawComment, false);
	const control = await getChangeControl(viewer.organisationId);
	if (freezeStops(control.freeze, viewer.userId)) return frozenResponse(control.freeze);
	// Held to what was submitted: the stored payload, exactly.
	if (sha256(row.payload) !== row.payloadHash) throw new ChangeControlError(m.CHANGE_NO_LONGER_VALID, 409, "payload_changed");
	const target = TARGETS[row.targetType as ChangeTargetType];
	if (!target) throw new ChangeControlError(m.CHANGE_NO_LONGER_VALID, 409, "unknown_target");
	let applied: unknown;
	try {
		const invalid = await target.validate(row);
		if (invalid) throw new ChangeControlError(invalid, 409, "invalid");
		// The organisation's policy is made before the transaction, the way every reader makes it.
		if (row.targetType !== "detection_rule" && row.targetType !== "feature_flag" && row.targetType !== "feature_flag_segment" && row.targetType !== "security_rules") await ensureOrganisationPolicy(row.organisationId);
		const now = new Date();
		applied = await prisma.$transaction(async (tx) => {
			const { count } = await tx.pendingPolicyChange.updateMany({
				where: { id: row.id, organisationId: row.organisationId, status: "pending" },
				data: { status: "applied", decidedByUserId: viewer.userId, decidedAt: now, decisionComment: comment, appliedAt: now },
			});
			if (count !== 1) throw new ChangeControlError(m.CHANGE_ALREADY_DECIDED, 409, "already_decided");
			return target.apply(tx, row, viewer.userId);
		});
	} catch (err) {
		if (err instanceof StaleChangeError) {
			await markStale(row, viewer);
			return Response.json({ err: m.CHANGE_STALE, code: "stale" }, { status: 409 });
		}
		throw err;
	}
	await target.after(row, applied).catch(() => undefined);
	await auditChange("policy-change.approve", row, { changes: changedPaths(storedDiff(row.diff)) });
	await auditChange("policy-change.apply", row, { changes: changedPaths(storedDiff(row.diff)), ...(row.revertOfVersion ? { revertOfVersion: row.revertOfVersion } : {}) });
	return Response.json({ pendingChange: await getChange(viewer, row.id) });
}

/** Rejects a pending change; a reason is required. The author withdraws rather than rejects their own. */
export async function rejectChange(viewer: Viewer, id: string, rawReason: unknown): Promise<PendingChangeView> {
	const m = getMessage();
	const row = await findChange(viewer, id);
	assertDecider(viewer, row);
	const reason = decisionComment(rawReason, true);
	const { count } = await prisma.pendingPolicyChange.updateMany({
		where: { id: row.id, organisationId: viewer.organisationId, status: "pending" },
		data: { status: "rejected", decidedByUserId: viewer.userId, decidedAt: new Date(), decisionComment: reason },
	});
	if (count !== 1) throw new ChangeControlError(m.CHANGE_ALREADY_DECIDED, 409, "already_decided");
	await auditChange("policy-change.reject", row);
	return getChange(viewer, row.id);
}

/** The author takes back their own pending change. */
export async function withdrawChange(viewer: Viewer, id: string): Promise<PendingChangeView> {
	const m = getMessage();
	const row = await findChange(viewer, id);
	if (row.authorUserId !== viewer.userId) throw new ChangeControlError(m.CHANGE_WITHDRAW_FORBIDDEN, 403, "not_author");
	if (row.status !== "pending") throw new ChangeControlError(m.CHANGE_ALREADY_DECIDED, 409, "already_decided");
	const { count } = await prisma.pendingPolicyChange.updateMany({
		where: { id: row.id, organisationId: viewer.organisationId, status: "pending", authorUserId: viewer.userId },
		data: { status: "withdrawn", decidedByUserId: viewer.userId, decidedAt: new Date() },
	});
	if (count !== 1) throw new ChangeControlError(m.CHANGE_ALREADY_DECIDED, 409, "already_decided");
	await auditChange("policy-change.withdraw", row);
	return getChange(viewer, row.id);
}

export function changeControlErrorResponse(err: unknown): Response {
	if (err instanceof ChangeControlError) return Response.json({ err: err.message, ...(err.code ? { code: err.code } : {}) }, { status: err.status });
	// A detection rule's own refusal (too many rules, a signal the author may not read): its message and status.
	if (err instanceof Error && typeof (err as { status?: unknown }).status === "number") {
		return Response.json({ err: err.message }, { status: (err as unknown as { status: number }).status });
	}
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}
