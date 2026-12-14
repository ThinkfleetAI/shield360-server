// SHIELD: management reviews — the stored records.
//
// Every read and write names the database config (environment) the request
// resolved to; a review in another one is not found, and a config id in a
// request body is never used. A change is applied only if the review is still
// as it was read. A signed-off review keeps the input pack generated at
// sign-off and changes no more, except the status of its actions (and a
// finding raised from one).

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { createFinding } from "@/lib/platform/governance/findings/records";
import { FINDING_LIMITS, type FindingView } from "@/lib/platform/governance/findings/types";
import { asInputPack, type InputPack } from "./input-pack";
import { periodError, type ActionDetails, type ReviewChange, type ReviewCreate, type ReviewDetails } from "./input";
import { allMembers } from "./members";
import { actionOverdue, actionStatusPatch, applyReviewStep, canRaiseActionFinding, reviewEditable, type ReviewRefusal } from "./review-workflow";
import { generateInputPack, liveGatherDeps, type GatherDeps } from "./gather";
import {
	MS_LIMITS,
	addDays,
	dayKey,
	isActionCategory,
	isActionStatus,
	isReviewStatus,
	startOfUtcDay,
	type ActionCounts,
	type ManagementReviewView,
	type ReviewActionView,
	type ReviewStatus,
} from "./types";

const SELECT = {
	id: true,
	title: true,
	periodFrom: true,
	periodTo: true,
	meetingDate: true,
	attendeeUserIds: true,
	externalAttendees: true,
	status: true,
	issuesChanges: true,
	interestedParties: true,
	improvementOpportunities: true,
	heldAt: true,
	heldByUserId: true,
	signedOffAt: true,
	signedOffByUserId: true,
	createdByUserId: true,
	createdAt: true,
	updatedAt: true,
} as const;

const ACTION_SELECT = {
	id: true,
	reviewId: true,
	category: true,
	description: true,
	owner: true,
	dueDate: true,
	status: true,
	findingId: true,
	completedAt: true,
	createdAt: true,
	updatedAt: true,
} as const;

export type ReviewRow = {
	id: string;
	title: string;
	periodFrom: Date;
	periodTo: Date;
	meetingDate: Date;
	attendeeUserIds: string[];
	externalAttendees: string[];
	status: string;
	issuesChanges: string;
	interestedParties: string;
	improvementOpportunities: string;
	heldAt: Date | null;
	heldByUserId: string | null;
	signedOffAt: Date | null;
	signedOffByUserId: string | null;
	createdByUserId: string | null;
	createdAt: Date;
	updatedAt: Date;
};

export type ActionRow = {
	id: string;
	reviewId: string;
	category: string;
	description: string;
	owner: string;
	dueDate: Date;
	status: string;
	findingId: string | null;
	completedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

export function toActionView(row: ActionRow, now: Date): ReviewActionView {
	const status = isActionStatus(row.status) ? row.status : "open";
	const dueDate = dayKey(row.dueDate);
	return {
		id: row.id,
		category: isActionCategory(row.category) ? row.category : "other",
		description: row.description,
		owner: row.owner,
		dueDate,
		status,
		findingId: row.findingId,
		completedAt: iso(row.completedAt),
		overdue: actionOverdue(status, dueDate, now),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export function countActions(actions: ReviewActionView[]): ActionCounts {
	const counts: ActionCounts = { total: actions.length, open: 0, done: 0, cancelled: 0, overdue: 0 };
	for (const a of actions) {
		if (a.status === "done") counts.done += 1;
		else if (a.status === "cancelled") counts.cancelled += 1;
		else counts.open += 1;
		if (a.overdue) counts.overdue += 1;
	}
	return counts;
}

export function toReviewView(row: ReviewRow, actions: ReviewActionView[]): ManagementReviewView {
	return {
		id: row.id,
		title: row.title,
		periodFrom: dayKey(row.periodFrom),
		periodTo: dayKey(row.periodTo),
		meetingDate: dayKey(row.meetingDate),
		attendeeUserIds: row.attendeeUserIds ?? [],
		externalAttendees: row.externalAttendees ?? [],
		status: isReviewStatus(row.status) ? row.status : "draft",
		issuesChanges: row.issuesChanges,
		interestedParties: row.interestedParties,
		improvementOpportunities: row.improvementOpportunities,
		heldAt: iso(row.heldAt),
		heldByUserId: row.heldByUserId,
		signedOffAt: iso(row.signedOffAt),
		signedOffByUserId: row.signedOffByUserId,
		createdByUserId: row.createdByUserId,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		actionCounts: countActions(actions),
	};
}

async function actionsOf(tenantId: string, reviewIds: string[], now: Date): Promise<Map<string, ReviewActionView[]>> {
	const out = new Map<string, ReviewActionView[]>();
	if (!reviewIds.length) return out;
	const rows = (await prisma.managementReviewAction.findMany({
		where: { databaseConfigId: tenantId, reviewId: { in: reviewIds } },
		select: ACTION_SELECT,
		orderBy: { createdAt: "asc" },
	})) as ActionRow[];
	for (const r of rows) {
		const list = out.get(r.reviewId) ?? [];
		list.push(toActionView(r, now));
		out.set(r.reviewId, list);
	}
	return out;
}

/** The environment's reviews, latest meeting first. */
export async function listReviews(tenantId: string, now = new Date()): Promise<ManagementReviewView[]> {
	const rows = (await prisma.managementReview.findMany({
		where: { databaseConfigId: tenantId },
		select: SELECT,
		orderBy: [{ meetingDate: "desc" }, { createdAt: "desc" }],
		take: MS_LIMITS.list,
	})) as ReviewRow[];
	const actions = await actionsOf(tenantId, rows.map((r) => r.id), now);
	return rows.map((r) => toReviewView(r, actions.get(r.id) ?? []));
}

async function readRow(tenantId: string, id: string): Promise<ReviewRow | null> {
	return (await prisma.managementReview.findFirst({ where: { id, databaseConfigId: tenantId }, select: SELECT })) as ReviewRow | null;
}

export type ManagementReviewDetail = ManagementReviewView & {
	actions: ReviewActionView[];
	inputPack: InputPack;
	/** True when the pack is the one kept at sign-off; false when it was generated for this request. */
	inputPackSnapshot: boolean;
	/** The previous review's decisions and actions as they stand now, with their text, for the pack's first section. */
	previousReview: { id: string; title: string; meetingDate: string; actions: ReviewActionView[] } | null;
};

/** One review with its actions and input pack; null when it is not in this environment. */
export async function getReview(tenantId: string, id: string, now = new Date(), deps: GatherDeps = liveGatherDeps): Promise<ManagementReviewDetail | null> {
	const row = await readRow(tenantId, id);
	if (!row) return null;
	const actions = (await actionsOf(tenantId, [id], now)).get(id) ?? [];
	const view = toReviewView(row, actions);
	let inputPack: InputPack | null = null;
	if (view.status === "signed_off") {
		const stored = await prisma.managementReview.findFirst({ where: { id, databaseConfigId: tenantId }, select: { inputPack: true } });
		inputPack = asInputPack(stored?.inputPack);
	}
	const snapshot = !!inputPack;
	if (!inputPack) inputPack = await generateInputPack(tenantId, { id, periodFrom: view.periodFrom, periodTo: view.periodTo, meetingDate: view.meetingDate }, now, deps);
	let previousReview: ManagementReviewDetail["previousReview"] = null;
	if (inputPack.previousReview) {
		const prev = await readRow(tenantId, inputPack.previousReview.id);
		if (prev) {
			const prevActions = (await actionsOf(tenantId, [prev.id], now)).get(prev.id) ?? [];
			previousReview = { id: prev.id, title: prev.title, meetingDate: dayKey(prev.meetingDate), actions: prevActions };
		}
	}
	return { ...view, actions, inputPack, inputPackSnapshot: snapshot, previousReview };
}

export type Refusal = ReviewRefusal;

export async function createReview(tenantId: string, input: ReviewCreate, userId: string): Promise<[Refusal | null, ManagementReviewView | null]> {
	const m = getMessage();
	if (!(await allMembers(tenantId, input.attendeeUserIds))) return [{ err: m.MS_NOT_A_MEMBER, status: 400 }, null];
	const row = (await prisma.managementReview.create({
		data: {
			databaseConfigId: tenantId,
			title: input.title,
			periodFrom: day(input.periodFrom),
			periodTo: day(input.periodTo),
			meetingDate: day(input.meetingDate),
			attendeeUserIds: input.attendeeUserIds,
			externalAttendees: input.externalAttendees,
			status: "draft",
			createdByUserId: userId,
			updatedByUserId: userId,
		},
		select: SELECT,
	})) as ReviewRow;
	return [null, toReviewView(row, [])];
}

export type ReviewSaved = {
	before: ManagementReviewView;
	after: ManagementReviewView;
	changed: string[];
	action: ReviewChange["action"];
	actionId?: string;
	actionStatus?: string;
	finding?: FindingView;
};

const REVIEW_KEYS: (keyof ReviewDetails)[] = [
	"title",
	"periodFrom",
	"periodTo",
	"meetingDate",
	"attendeeUserIds",
	"externalAttendees",
	"issuesChanges",
	"interestedParties",
	"improvementOpportunities",
];
const ACTION_KEYS: (keyof ActionDetails)[] = ["category", "description", "owner", "dueDate"];

const same = (a: unknown, b: unknown) => (Array.isArray(a) && Array.isArray(b) ? a.join("\u0000") === b.join("\u0000") : a === b);

async function readAction(tenantId: string, reviewId: string, actionId: string): Promise<ActionRow | null> {
	return (await prisma.managementReviewAction.findFirst({ where: { id: actionId, reviewId, databaseConfigId: tenantId }, select: ACTION_SELECT })) as ActionRow | null;
}

/** Claims the review for a change: only if nobody changed it since it was read. */
async function claim(tenantId: string, row: ReviewRow, status: ReviewStatus, data: Record<string, unknown>, userId: string): Promise<boolean> {
	const { count } = await prisma.managementReview.updateMany({
		where: { id: row.id, databaseConfigId: tenantId, status, updatedAt: row.updatedAt },
		data: { ...data, updatedByUserId: userId },
	});
	return count === 1;
}

/** Applies a change, a step, or a change to its actions to one review of the environment. */
export async function changeReview(
	tenantId: string,
	id: string,
	change: ReviewChange,
	userId: string,
	now = new Date(),
	deps: GatherDeps = liveGatherDeps
): Promise<[Refusal | null, ReviewSaved | null]> {
	const m = getMessage();
	const row = await readRow(tenantId, id);
	if (!row) return [{ err: m.REVIEW_NOT_FOUND, status: 404 }, null];
	const actions = (await actionsOf(tenantId, [id], now)).get(id) ?? [];
	const before = toReviewView(row, actions);
	const editable = reviewEditable(before.status);
	const result = async (extra: Partial<ReviewSaved> & { changed: string[] }): Promise<[null, ReviewSaved]> => {
		const saved = await readRow(tenantId, id);
		const after = saved ? toReviewView(saved, (await actionsOf(tenantId, [id], now)).get(id) ?? []) : before;
		return [null, { before, after, action: change.action, ...extra }];
	};

	switch (change.action) {
		case "update": {
			if (!editable) return [{ err: m.REVIEW_LOCKED, status: 409 }, null];
			const current: ReviewDetails = {
				title: before.title,
				periodFrom: before.periodFrom,
				periodTo: before.periodTo,
				meetingDate: before.meetingDate,
				attendeeUserIds: before.attendeeUserIds,
				externalAttendees: before.externalAttendees,
				issuesChanges: before.issuesChanges,
				interestedParties: before.interestedParties,
				improvementOpportunities: before.improvementOpportunities,
			};
			const next = { ...current, ...change.patch };
			const period = periodError(next.periodFrom, next.periodTo);
			if (period) return [{ err: period, status: 400 }, null];
			if (change.patch.attendeeUserIds && !(await allMembers(tenantId, change.patch.attendeeUserIds))) return [{ err: m.MS_NOT_A_MEMBER, status: 400 }, null];
			// A held review keeps someone in the room.
			if (before.status === "held" && next.attendeeUserIds.length + next.externalAttendees.length < 1) return [{ err: m.REVIEW_ATTENDEES_REQUIRED, status: 400 }, null];
			const data: Record<string, unknown> = {};
			const changed: string[] = [];
			for (const key of REVIEW_KEYS) {
				if (same(current[key], next[key])) continue;
				data[key] = key === "periodFrom" || key === "periodTo" || key === "meetingDate" ? day(next[key] as string) : next[key];
				changed.push(key);
			}
			if (!changed.length) return [null, { before, after: before, changed: [], action: "update" }];
			if (!(await claim(tenantId, row, before.status, data, userId))) return [{ err: m.MS_CHANGED_MEANWHILE, status: 409 }, null];
			return result({ changed });
		}
		case "hold":
		case "sign_off": {
			const [refusal, patch] = applyReviewStep(
				{ status: before.status, meetingDate: before.meetingDate, attendees: before.attendeeUserIds.length + before.externalAttendees.length },
				change.action,
				now,
				userId
			);
			if (refusal || !patch) return [refusal, null];
			const data: Record<string, unknown> = { ...patch };
			if (change.action === "sign_off") {
				// Kept as it stands now, so the record does not change when the data behind it ages out.
				const pack = await generateInputPack(tenantId, { id, periodFrom: before.periodFrom, periodTo: before.periodTo, meetingDate: before.meetingDate }, now, deps);
				data.inputPack = pack as unknown as object;
				data.inputPackGeneratedAt = now;
			}
			if (!(await claim(tenantId, row, before.status, data, userId))) return [{ err: m.MS_CHANGED_MEANWHILE, status: 409 }, null];
			return result({ changed: Object.keys(data).filter((k) => k !== "status" && k !== "inputPack") });
		}
		case "add_action": {
			if (!editable) return [{ err: m.REVIEW_LOCKED, status: 409 }, null];
			if (actions.length >= MS_LIMITS.actionsPerReview) return [{ err: m.REVIEW_TOO_MANY_ACTIONS(MS_LIMITS.actionsPerReview), status: 409 }, null];
			if (!(await claim(tenantId, row, before.status, {}, userId))) return [{ err: m.MS_CHANGED_MEANWHILE, status: 409 }, null];
			const created = await prisma.managementReviewAction.create({
				data: {
					reviewId: id,
					databaseConfigId: tenantId,
					category: change.item.category,
					description: change.item.description,
					owner: change.item.owner,
					dueDate: day(change.item.dueDate),
					status: "open",
					createdByUserId: userId,
					updatedByUserId: userId,
				},
				select: { id: true },
			});
			return result({ changed: ["actions"], actionId: created.id, actionStatus: "open" });
		}
		case "update_action": {
			const action = await readAction(tenantId, id, change.actionId);
			if (!action) return [{ err: m.REVIEW_ACTION_NOT_FOUND, status: 404 }, null];
			const view = toActionView(action, now);
			const data: Record<string, unknown> = {};
			const changed: string[] = [];
			for (const key of ACTION_KEYS) {
				const value = change.patch[key];
				if (value === undefined || same(view[key], value)) continue;
				// Signed off: what was decided stands; only its progress moves.
				if (!editable) return [{ err: m.REVIEW_LOCKED_ACTION_STATUS_ONLY, status: 409 }, null];
				data[key] = key === "dueDate" ? day(value) : value;
				changed.push(key);
			}
			if (change.patch.status && change.patch.status !== view.status) {
				Object.assign(data, actionStatusPatch(change.patch.status, now));
				changed.push("status");
			}
			if (!changed.length) return [null, { before, after: before, changed: [], action: change.action, actionId: action.id, actionStatus: view.status }];
			const { count } = await prisma.managementReviewAction.updateMany({
				where: { id: action.id, reviewId: id, databaseConfigId: tenantId, updatedAt: action.updatedAt },
				data: { ...data, updatedByUserId: userId },
			});
			if (count !== 1) return [{ err: m.MS_CHANGED_MEANWHILE, status: 409 }, null];
			return result({ changed, actionId: action.id, actionStatus: (data.status as string | undefined) ?? view.status });
		}
		case "remove_action": {
			if (!editable) return [{ err: m.REVIEW_LOCKED, status: 409 }, null];
			const action = await readAction(tenantId, id, change.actionId);
			if (!action) return [{ err: m.REVIEW_ACTION_NOT_FOUND, status: 404 }, null];
			if (!(await claim(tenantId, row, before.status, {}, userId))) return [{ err: m.MS_CHANGED_MEANWHILE, status: 409 }, null];
			await prisma.managementReviewAction.deleteMany({ where: { id: action.id, reviewId: id, databaseConfigId: tenantId } });
			return result({ changed: ["actions"], actionId: action.id });
		}
		case "raise_finding": {
			const action = await readAction(tenantId, id, change.actionId);
			if (!action) return [{ err: m.REVIEW_ACTION_NOT_FOUND, status: 404 }, null];
			const view = toActionView(action, now);
			if (!canRaiseActionFinding(view)) return [{ err: view.findingId ? m.REVIEW_FINDING_ALREADY_RAISED : m.REVIEW_FINDING_NOT_ALLOWED, status: 409 }, null];
			const today = dayKey(startOfUtcDay(now));
			const due = change.dueDate ?? (view.dueDate >= today ? view.dueDate : dayKey(addDays(startOfUtcDay(now), 30)));
			const [refusal, finding] = await createFinding(
				tenantId,
				{
					source: "management_review",
					title: view.description.slice(0, FINDING_LIMITS.title),
					description: m.REVIEW_FINDING_DESCRIPTION(before.meetingDate),
					severity: change.severity ?? "medium",
					owner: view.owner.slice(0, FINDING_LIMITS.owner),
					dueDate: due,
					framework: "",
					controlIds: [],
					riskId: null,
					suggestionKey: null,
					sourceRecordId: id,
				},
				userId,
				now
			);
			if (refusal || !finding) return [{ err: refusal?.err ?? m.OPERATION_FAILED, status: 409 }, null];
			const { count } = await prisma.managementReviewAction.updateMany({
				where: { id: action.id, reviewId: id, databaseConfigId: tenantId, findingId: null },
				data: { findingId: finding.id, updatedByUserId: userId },
			});
			if (count !== 1) {
				await prisma.complianceFinding.deleteMany({ where: { id: finding.id, databaseConfigId: tenantId } });
				return [{ err: m.REVIEW_FINDING_ALREADY_RAISED, status: 409 }, null];
			}
			return result({ changed: ["findingId"], actionId: action.id, actionStatus: view.status, finding });
		}
	}
	return [{ err: m.MS_INVALID_ACTION, status: 400 }, null];
}

/** Reviews that met in a period, with their actions and the input pack kept at sign-off, for the evidence package. At most `limit` + 1. */
export async function reviewsForEvidence(tenantId: string, from: string, to: string, limit: number, now = new Date()) {
	const rows = (await prisma.managementReview.findMany({
		where: { databaseConfigId: tenantId, meetingDate: { gte: day(from), lte: day(to) } },
		select: { ...SELECT, inputPack: true },
		orderBy: [{ meetingDate: "asc" }, { createdAt: "asc" }],
		take: limit + 1,
	})) as (ReviewRow & { inputPack: unknown })[];
	const actions = await actionsOf(tenantId, rows.map((r) => r.id), now);
	return rows.map((r) => {
		const list = actions.get(r.id) ?? [];
		return { ...toReviewView(r, list), actions: list, inputPack: r.status === "signed_off" ? asInputPack(r.inputPack) : null };
	});
}
