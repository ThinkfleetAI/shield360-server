import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { diffValues } from "@/lib/platform/change-control/diff";
import { type ChangeContext, checkChange } from "@/lib/platform/change-control/settings";
import { ChangeControlError, submitChange, submittedResponse } from "@/lib/platform/change-control/store";
import { CHANGE_COMMENT_FIELD, type ChangeOperation } from "@/lib/platform/change-control/types";
import { parseFlagInput } from "./parse";
import { assertSegmentsExist } from "./segments";
import { FlagError, type FlagScope } from "./scope";
import {
	NEW_FLAG_HASH,
	audit,
	auditFlagUpdate,
	fieldsOf,
	findRow,
	flagHash,
	newSalt,
	snapshotOf,
	toView,
	versionSnapshot,
	writeFlagCreate,
	writeFlagUpdate,
	type FlagChangeMeta,
	type Row,
} from "./store";
import type { FlagChange, FlagFields, FlagView } from "./types";

// SHIELD: feature flags under change control — the same policy change control
// the enforcement policy and detection rules use. Every create, edit, toggle,
// archive and revert goes through it: a freeze stops the change (423), a
// missing required comment refuses it (400), and when the organisation
// requires approval it becomes a pending change (202) holding the whole
// validated flag, applied only by a second person and only while the flag is
// still the version it was made against. Otherwise it is saved at once, with
// the comment on its version. Every save is a version either way.

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The flag fields of a body, and its change comment beside them. */
function split(body: unknown): { input: unknown; comment: unknown } {
	if (!isRecord(body)) return { input: body, comment: undefined };
	const { [CHANGE_COMMENT_FIELD]: comment, ...input } = body;
	return { input, comment };
}

async function gate(scope: FlagScope, rawComment: unknown): Promise<{ response: Response } | { context: ChangeContext }> {
	const [stopped, context] = await checkChange(scope.organisationId, scope.userId, rawComment);
	if (stopped) return { response: stopped };
	return { context: context! };
}

/** What a pending flag change applies: the whole flag as validated, and for a new one its salt. */
export type FlagPayload = { op: "create"; fields: FlagFields; salt: string } | { op: "update"; fields: FlagFields; change: FlagChange };

async function propose(
	scope: FlagScope,
	input: { operation: ChangeOperation; row: Row | null; payload: FlagPayload; comment: string; revertOfVersion?: number }
): Promise<Response> {
	const before = input.row ? snapshotOf(fieldsOf(input.row)) : null;
	const diff = diffValues(before, snapshotOf(input.payload.fields));
	try {
		const pending = await submitChange({
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			targetType: "feature_flag",
			targetId: input.row?.id ?? "",
			operation: input.operation,
			revertOfVersion: input.revertOfVersion ?? null,
			title: input.payload.fields.name || input.payload.fields.key,
			payload: JSON.stringify(input.payload),
			baseHash: input.row ? flagHash(input.row) : NEW_FLAG_HASH,
			diff,
			authorUserId: scope.userId,
			comment: input.comment,
		});
		// The author is the viewer: they may withdraw it, never approve it.
		const viewer = { kind: "user" as const, userId: scope.userId, organisationId: scope.organisationId, roleKey: "", permissions: scope.permissions };
		return submittedResponse(pending, viewer, { data: null });
	} catch (err) {
		if (err instanceof ChangeControlError) throw new FlagError(err.message, err.status);
		throw err;
	}
}

/** Writes an update now (no approval needed) and records it. */
async function applyUpdate(scope: FlagScope, row: Row, fields: FlagFields, meta: FlagChangeMeta): Promise<FlagView> {
	const written = await writeFlagUpdate(prisma, scope, row, fields, meta);
	if (!written) return toView(row);
	await auditFlagUpdate(scope, row, written);
	return toView(await findRow(scope.databaseConfigId, row.id));
}

async function changeFlag(scope: FlagScope, row: Row, fields: FlagFields, comment: unknown, change: FlagChange | undefined, operation: ChangeOperation, revertOfVersion?: number): Promise<FlagView | Response> {
	const checked = await gate(scope, comment);
	if ("response" in checked) return checked.response;
	if (checked.context.control.requireApproval) {
		return propose(scope, {
			operation,
			row,
			payload: { op: "update", fields, change: change ?? "updated" },
			comment: checked.context.comment,
			revertOfVersion,
		});
	}
	return applyUpdate(scope, row, fields, { comment: checked.context.comment, ...(change ? { change } : {}) });
}

const assertNotArchived = (row: Row) => {
	if (row.archived) throw new FlagError(getMessage().FLAG_ARCHIVED_READ_ONLY, 409);
};

export async function createFlagChange(scope: FlagScope, body: unknown): Promise<FlagView | Response> {
	const { input, comment } = split(body);
	const fields = parseFlagInput(input);
	await assertSegmentsExist(scope.databaseConfigId, fields.rules);
	const checked = await gate(scope, comment);
	if ("response" in checked) return checked.response;
	const salt = newSalt();
	if (checked.context.control.requireApproval) {
		return propose(scope, { operation: "create", row: null, payload: { op: "create", fields, salt }, comment: checked.context.comment });
	}
	const row = await writeFlagCreate(prisma, scope, fields, salt, { comment: checked.context.comment });
	await audit("feature-flag.create", scope, row.id, { key: row.key, type: row.type, on: row.on, version: 1 });
	return toView(row);
}

export async function updateFlagChange(scope: FlagScope, id: string, body: unknown): Promise<FlagView | Response> {
	const { input, comment } = split(body);
	const row = await findRow(scope.databaseConfigId, id);
	assertNotArchived(row);
	const fields = parseFlagInput(input, fieldsOf(row));
	await assertSegmentsExist(scope.databaseConfigId, fields.rules);
	return changeFlag(scope, row, fields, comment, undefined, "update");
}

/** Switches a flag on or off. */
export async function toggleFlagChange(scope: FlagScope, id: string, body: unknown): Promise<FlagView | Response> {
	const m = getMessage();
	if (!isRecord(body) || typeof body.on !== "boolean") throw new FlagError(m.MALFORMED_INPUTS, 400);
	const row = await findRow(scope.databaseConfigId, id);
	assertNotArchived(row);
	const fields = { ...fieldsOf(row), on: body.on };
	return changeFlag(scope, row, fields, body[CHANGE_COMMENT_FIELD], body.on ? "enabled" : "disabled", "update");
}

/** Archives a flag (it stops being served to SDKs) or restores it. An archived flag is switched off. */
export async function archiveFlagChange(scope: FlagScope, id: string, body: unknown): Promise<FlagView | Response> {
	const m = getMessage();
	if (!isRecord(body) || typeof body.archived !== "boolean") throw new FlagError(m.MALFORMED_INPUTS, 400);
	const row = await findRow(scope.databaseConfigId, id);
	const current = fieldsOf(row);
	const fields = { ...current, archived: body.archived, on: body.archived ? false : current.on };
	return changeFlag(scope, row, fields, body[CHANGE_COMMENT_FIELD], body.archived ? "archived" : "restored", "update");
}

/** Restores a flag to an earlier version: that version, validated as a save would be, as a change of its own. */
export async function revertFlagChange(scope: FlagScope, id: string, body: unknown): Promise<FlagView | Response> {
	const m = getMessage();
	if (!isRecord(body)) throw new FlagError(m.MALFORMED_INPUTS, 400);
	const version = body.version;
	if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > 1_000_000) throw new FlagError(m.MALFORMED_INPUTS, 400);
	const row = await findRow(scope.databaseConfigId, id);
	assertNotArchived(row);
	const snapshot = await versionSnapshot(row.id, version);
	if (!snapshot || !isRecord(snapshot)) throw new FlagError(m.FLAG_VERSION_NOT_FOUND, 404);
	const current = fieldsOf(row);
	let fields: FlagFields;
	try {
		const { key: _key, on: _on, archived: _archived, ...editable } = snapshot;
		// The key never changes, and a revert restores what the flag serves, not whether it is on.
		fields = { ...parseFlagInput(editable, current), on: current.on, archived: false };
	} catch {
		throw new FlagError(m.FLAG_VERSION_NO_LONGER_VALID, 409);
	}
	await assertSegmentsExist(scope.databaseConfigId, fields.rules);
	return changeFlag(scope, row, fields, body[CHANGE_COMMENT_FIELD], "reverted", "revert", version);
}
