import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import {
	CHANGE_LIMITS,
	DEFAULT_CHANGE_CONTROL,
	type ChangeControlSettings,
	type CommentMode,
	type FreezeSettings,
	checkComment,
	freezeInForce,
	freezeStops,
	isCommentMode,
} from "./types";

// SHIELD: change control — an organisation's settings, read and written, and
// the checks every policy and detection-rule change goes through first: is a
// freeze stopping this person (423 with its reason), and is the comment the
// organisation asks for there (400).

type Row = {
	requireApproval: boolean;
	commentMode: string;
	freezeEnabled: boolean;
	freezeStartsAt: Date | null;
	freezeEndsAt: Date | null;
	freezeReason: string;
	freezeExceptionUserIds: string[];
	updatedAt: Date;
};

function settingsOf(row: Row | null): ChangeControlSettings {
	if (!row) return { ...DEFAULT_CHANGE_CONTROL, freeze: { ...DEFAULT_CHANGE_CONTROL.freeze, exceptionUserIds: [] } };
	return {
		requireApproval: row.requireApproval === true,
		// A value this does not know reads as the strictest: a comment is required.
		commentMode: isCommentMode(row.commentMode) ? row.commentMode : "required",
		freeze: {
			enabled: row.freezeEnabled === true,
			startsAt: row.freezeStartsAt ? row.freezeStartsAt.toISOString() : null,
			endsAt: row.freezeEndsAt ? row.freezeEndsAt.toISOString() : null,
			reason: row.freezeReason || "",
			exceptionUserIds: Array.isArray(row.freezeExceptionUserIds) ? row.freezeExceptionUserIds : [],
		},
		updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
	};
}

/** The organisation's settings; the defaults (changes apply at once, no freeze) when it has none. */
export async function getChangeControl(organisationId: string): Promise<ChangeControlSettings> {
	const row = (await prisma.policyChangeControl.findUnique({ where: { organisationId } })) as Row | null;
	return settingsOf(row);
}

export type ChangeControlInput = {
	requireApproval?: boolean;
	commentMode?: CommentMode;
	freeze?: { enabled: boolean; startsAt: Date | null; endsAt: Date | null; reason: string; exceptionUserIds: string[] };
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

function dateOf(value: unknown): Date | null | "invalid" {
	if (value === null || value === undefined || value === "") return null;
	if (typeof value !== "string" || value.length > 40) return "invalid";
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? "invalid" : date;
}

/** Settings from a request body, or the message saying what is wrong. Nothing unknown is accepted. */
export function parseChangeControlInput(body: unknown): [string | null, ChangeControlInput | null] {
	const m = getMessage();
	if (!isRecord(body)) return [m.MALFORMED_INPUTS, null];
	const allowed = new Set(["requireApproval", "commentMode", "freeze"]);
	if (Object.keys(body).some((k) => !allowed.has(k))) return [m.MALFORMED_INPUTS, null];
	const out: ChangeControlInput = {};
	if (body.requireApproval !== undefined) {
		if (typeof body.requireApproval !== "boolean") return [m.MALFORMED_INPUTS, null];
		out.requireApproval = body.requireApproval;
	}
	if (body.commentMode !== undefined) {
		if (!isCommentMode(body.commentMode)) return [m.CHANGE_CONTROL_INVALID_COMMENT_MODE, null];
		out.commentMode = body.commentMode;
	}
	if (body.freeze !== undefined) {
		const f = body.freeze;
		if (!isRecord(f) || typeof f.enabled !== "boolean") return [m.MALFORMED_INPUTS, null];
		const startsAt = dateOf(f.startsAt);
		const endsAt = dateOf(f.endsAt);
		if (startsAt === "invalid" || endsAt === "invalid") return [m.CHANGE_CONTROL_INVALID_FREEZE_WINDOW, null];
		if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) return [m.CHANGE_CONTROL_INVALID_FREEZE_WINDOW, null];
		const reason = f.reason === undefined || f.reason === null ? "" : f.reason;
		if (typeof reason !== "string" || reason.trim().length > CHANGE_LIMITS.maxFreezeReason) return [m.CHANGE_CONTROL_INVALID_FREEZE_REASON, null];
		if (f.enabled && !reason.trim()) return [m.CHANGE_CONTROL_FREEZE_REASON_REQUIRED, null];
		const ids = f.exceptionUserIds === undefined ? [] : f.exceptionUserIds;
		if (!Array.isArray(ids) || ids.length > CHANGE_LIMITS.maxExceptionUsers || !ids.every((id) => typeof id === "string" && USER_ID.test(id))) {
			return [m.CHANGE_CONTROL_INVALID_EXCEPTIONS, null];
		}
		out.freeze = { enabled: f.enabled, startsAt, endsAt, reason: reason.trim(), exceptionUserIds: Array.from(new Set(ids as string[])) };
	}
	return [null, out];
}

/** Whether every exception is a member of the organisation: nobody outside it is named. */
export async function exceptionsAreMembers(organisationId: string, userIds: string[]): Promise<boolean> {
	if (!userIds.length) return true;
	const members = await prisma.organisationUser.findMany({ where: { organisationId, userId: { in: userIds } }, select: { userId: true } });
	return new Set(members.map((r) => r.userId)).size === userIds.length;
}

export async function saveChangeControl(organisationId: string, input: ChangeControlInput, userId: string): Promise<ChangeControlSettings> {
	const data: Record<string, unknown> = { updatedByUserId: userId };
	if (input.requireApproval !== undefined) data.requireApproval = input.requireApproval;
	if (input.commentMode !== undefined) data.commentMode = input.commentMode;
	if (input.freeze) {
		data.freezeEnabled = input.freeze.enabled;
		data.freezeStartsAt = input.freeze.startsAt;
		data.freezeEndsAt = input.freeze.endsAt;
		data.freezeReason = input.freeze.reason;
		data.freezeExceptionUserIds = input.freeze.exceptionUserIds;
	}
	const row = (await prisma.policyChangeControl.upsert({
		where: { organisationId },
		create: { organisationId, ...data },
		update: data,
	})) as Row;
	return settingsOf(row);
}

/** The freeze in a response, for the banner. */
export function freezeView(freeze: FreezeSettings, userId?: string | null, now = new Date()) {
	return {
		...freeze,
		inForce: freezeInForce(freeze, now),
		stopsYou: freezeStops(freeze, userId, now),
	};
}

/** 423 with the freeze's reason, for a change a freeze stops. */
export function frozenResponse(freeze: FreezeSettings): Response {
	const m = getMessage();
	return Response.json(
		{
			err: freeze.reason ? m.CHANGE_FREEZE_ACTIVE_WITH_REASON(freeze.reason) : m.CHANGE_FREEZE_ACTIVE,
			code: "change_freeze",
			freeze: { reason: freeze.reason, endsAt: freeze.endsAt },
		},
		{ status: 423 }
	);
}

export type ChangeContext = { control: ChangeControlSettings; comment: string };

/**
 * What every policy and detection-rule change checks first: a freeze that
 * stops this person (423), then the comment (400). The response to send, or
 * the settings and the comment to carry.
 */
export async function checkChange(organisationId: string, userId: string, rawComment: unknown): Promise<[Response, null] | [null, ChangeContext]> {
	const m = getMessage();
	const control = await getChangeControl(organisationId);
	if (freezeStops(control.freeze, userId)) return [frozenResponse(control.freeze), null];
	const checked = checkComment(rawComment, control.commentMode);
	if (!checked.ok) {
		const message = checked.error === "required" ? m.CHANGE_COMMENT_REQUIRED : checked.error === "too_long" ? m.CHANGE_COMMENT_TOO_LONG : m.MALFORMED_INPUTS;
		return [Response.json({ err: message, code: `comment_${checked.error}` }, { status: 400 }), null];
	}
	return [null, { control, comment: checked.comment }];
}
