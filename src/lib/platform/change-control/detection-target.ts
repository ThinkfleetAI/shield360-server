import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { parseRuleInput, type DetectionRuleFields } from "@/lib/platform/detections/parse";
import { DetectionError } from "@/lib/platform/detections/scope";
import {
	NEW_RULE_HASH,
	audit as auditRule,
	auditRuleUpdate,
	findRow,
	ruleHash,
	type RuleUpdateWritten,
	writeRuleCreate,
	writeRuleDelete,
	writeRuleUpdate,
} from "@/lib/platform/detections/store";
import { StaleChangeError, configHash } from "./hash";
import type { PendingRow, Target } from "./store";

// SHIELD: change control — applying an approved detection-rule change. Its
// own module, loaded only when one is approved: the detection modules bring
// the session stack with them.
//
// The payload is { op, fields?, templateKey? }: the whole rule as validated
// when it was submitted. It is validated again (and must come back exactly
// as stored), its config must still be a project's of the organisation, and
// an update or delete applies only while the rule is still the version it
// was made against.

type DetectionPayload = { op: "create" | "update" | "delete"; fields?: DetectionRuleFields; templateKey?: string | null };

function detectionPayload(payload: string): DetectionPayload | null {
	let raw: Partial<DetectionPayload> | undefined;
	try {
		raw = JSON.parse(payload);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || !["create", "update", "delete"].includes(String(raw.op))) return null;
	if (raw.op === "delete") return { op: "delete" };
	const [err, fields] = parseRuleInput(raw.fields);
	// Validates now as it did when submitted, to the same rule (key order aside).
	if (err || !fields || configHash(fields) !== configHash(raw.fields)) return null;
	return { op: raw.op as DetectionPayload["op"], fields, templateKey: typeof raw.templateKey === "string" ? raw.templateKey : null };
}

export const detectionTarget: Target = {
	async validate(row: PendingRow) {
		if (!row.databaseConfigId || !row.projectId) return getMessage().CHANGE_NO_LONGER_VALID;
		const config = await prisma.databaseConfig.findUnique({
			where: { id: row.databaseConfigId },
			select: { projectId: true, project: { select: { organisationId: true } } },
		});
		// The environment was deleted or moved: there is nothing left to apply it to.
		if (!config || config.projectId !== row.projectId || config.project?.organisationId !== row.organisationId) throw new StaleChangeError();
		return detectionPayload(row.payload) ? null : getMessage().CHANGE_NO_LONGER_VALID;
	},
	async apply(tx, row, approverUserId) {
		const payload = detectionPayload(row.payload)!;
		const writer = { organisationId: row.organisationId, projectId: row.projectId!, databaseConfigId: row.databaseConfigId!, userId: row.authorUserId };
		const meta = { comment: row.comment, approvedByUserId: approverUserId, ...(row.operation === "revert" ? { change: "reverted" as const } : {}) };
		try {
			if (payload.op === "create") {
				if (row.baseHash !== NEW_RULE_HASH) throw new StaleChangeError();
				const created = await writeRuleCreate(tx, writer, payload.fields!, payload.templateKey ?? null, meta);
				await tx.pendingPolicyChange.update({ where: { id: row.id }, data: { targetId: created.id } });
				row.targetId = created.id;
				return null;
			}
			const live = await findRow(writer.databaseConfigId, row.targetId, tx);
			if (ruleHash(live) !== row.baseHash) throw new StaleChangeError();
			if (payload.op === "delete") {
				await writeRuleDelete(tx, writer.databaseConfigId, live);
				return null;
			}
			return await writeRuleUpdate(tx, writer, live, payload.fields!, meta);
		} catch (err) {
			// Gone, or saved by someone else in between: the change no longer applies to what is there.
			if (err instanceof DetectionError && (err.status === 404 || err.status === 409)) throw new StaleChangeError();
			throw err;
		}
	},
	async after(row, applied) {
		const payload = detectionPayload(row.payload);
		if (!payload) return;
		const scope = { databaseConfigId: row.databaseConfigId!, projectId: row.projectId! };
		const extra = { approvedChange: row.id };
		if (payload.op === "create") {
			await auditRule("detection-rule.create", scope, row.targetId, {
				kind: payload.fields?.definition.kind,
				enabled: payload.fields?.enabled,
				version: 1,
				...(payload.templateKey ? { template: payload.templateKey } : {}),
				...extra,
			});
		} else if (payload.op === "delete") {
			await auditRule("detection-rule.delete", scope, row.targetId, extra);
		} else if (applied) {
			await auditRuleUpdate(scope, row.targetId, payload.fields!, applied as RuleUpdateWritten, extra);
		}
	},
};
