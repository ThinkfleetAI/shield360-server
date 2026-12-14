import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import type { FlagChange, FlagFields } from "@/lib/platform/flags/types";
import type { FlagUpdateWritten } from "@/lib/platform/flags/store";
import { StaleChangeError, configHash } from "./hash";
import type { PendingRow, Target } from "./store";

// SHIELD: change control — applying an approved feature-flag change. Its own
// module, loaded only when one is approved.
//
// The payload is { op: "create", fields, salt } or { op: "update", fields,
// change }: the whole flag as validated when it was submitted. It is
// validated again (and must come back exactly as stored), its environment
// must still be a project's of the organisation, and an update applies only
// while the flag is still the version it was made against.

type Payload = { op: "create"; fields: FlagFields; salt: string } | { op: "update"; fields: FlagFields; change: FlagChange };

const SALT = /^[A-Za-z0-9_-]{1,64}$/;

async function flagPayload(payload: string): Promise<Payload | null> {
	const { parseFlagInput } = await import("@/lib/platform/flags/parse");
	const { FLAG_CHANGES } = await import("@/lib/platform/flags/types");
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(payload);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || (raw.op !== "create" && raw.op !== "update")) return null;
	const stored = raw.fields as Record<string, unknown> | undefined;
	if (!stored || typeof stored !== "object") return null;
	let fields: FlagFields;
	try {
		// Validated now as it was when submitted, to the same flag (key order aside).
		const { archived, ...input } = stored;
		const parsed = parseFlagInput(input);
		fields = { ...parsed, archived: archived === true };
	} catch {
		return null;
	}
	if (configHash(fields) !== configHash(stored)) return null;
	if (raw.op === "create") {
		if (typeof raw.salt !== "string" || !SALT.test(raw.salt) || fields.archived) return null;
		return { op: "create", fields, salt: raw.salt };
	}
	if (typeof raw.change !== "string" || !(FLAG_CHANGES as readonly string[]).includes(raw.change)) return null;
	return { op: "update", fields, change: raw.change as FlagChange };
}

export const flagTarget: Target = {
	async validate(row: PendingRow) {
		if (!row.databaseConfigId || !row.projectId) return getMessage().CHANGE_NO_LONGER_VALID;
		const config = await prisma.databaseConfig.findUnique({
			where: { id: row.databaseConfigId },
			select: { projectId: true, project: { select: { organisationId: true } } },
		});
		// The environment was deleted or moved: there is nothing left to apply it to.
		if (!config || config.projectId !== row.projectId || config.project?.organisationId !== row.organisationId) throw new StaleChangeError();
		return (await flagPayload(row.payload)) ? null : getMessage().CHANGE_NO_LONGER_VALID;
	},
	async apply(tx, row, approverUserId) {
		const { FlagError } = await import("@/lib/platform/flags/scope");
		const store = await import("@/lib/platform/flags/store");
		const payload = (await flagPayload(row.payload))!;
		const writer = { organisationId: row.organisationId, projectId: row.projectId!, databaseConfigId: row.databaseConfigId!, userId: row.authorUserId };
		const meta = { comment: row.comment, approvedByUserId: approverUserId };
		try {
			if (payload.op === "create") {
				if (row.baseHash !== store.NEW_FLAG_HASH) throw new StaleChangeError();
				const created = await store.writeFlagCreate(tx, writer, payload.fields, payload.salt, meta);
				await tx.pendingPolicyChange.update({ where: { id: row.id }, data: { targetId: created.id } });
				row.targetId = created.id;
				return { key: created.key };
			}
			const live = await store.findRow(writer.databaseConfigId, row.targetId, tx);
			if (store.flagHash(live) !== row.baseHash) throw new StaleChangeError();
			const written = await store.writeFlagUpdate(tx, writer, live, payload.fields, { ...meta, change: payload.change });
			return written ? { key: live.key, written } : null;
		} catch (err) {
			// Gone, or saved by someone else in between, or the key was taken: the change no longer applies.
			if (err instanceof FlagError && (err.status === 404 || err.status === 409)) throw new StaleChangeError();
			throw err;
		}
	},
	async after(row, applied) {
		const store = await import("@/lib/platform/flags/store");
		const payload = await flagPayload(row.payload);
		if (!payload || !applied) return;
		const scope = { databaseConfigId: row.databaseConfigId!, projectId: row.projectId! };
		const extra = { approvedChange: row.id };
		const result = applied as { key: string; written?: FlagUpdateWritten };
		if (payload.op === "create") {
			await store.audit("feature-flag.create", scope, row.targetId, { key: result.key, type: payload.fields.type, on: payload.fields.on, version: 1, ...extra });
		} else if (result.written) {
			await store.auditFlagUpdate(scope, { id: row.targetId, key: result.key }, result.written, extra);
		}
	},
};
