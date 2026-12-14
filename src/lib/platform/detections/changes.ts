import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { diffValues } from "@/lib/platform/change-control/diff";
import { type ChangeContext, checkChange } from "@/lib/platform/change-control/settings";
import { ChangeControlError, submitChange, submittedResponse } from "@/lib/platform/change-control/store";
import { CHANGE_COMMENT_FIELD, type ChangeOperation } from "@/lib/platform/change-control/types";
import { DEFAULT_ACTIONS, parseRuleInput, type DetectionRuleFields } from "./parse";
import { DetectionError, type DetectionScope } from "./scope";
import {
	NEW_RULE_HASH,
	createDetectionRule,
	deleteDetectionRule,
	fieldsOf,
	findRow,
	parseRuleFor,
	ruleHash,
	ruleSnapshot,
	toView,
	updateDetectionRule,
	type Row,
} from "./store";
import { detectionTemplate, isTemplateKey } from "./templates";
import type { DetectionRuleView } from "./types";

// SHIELD: change control for detection rules — what the create, change,
// delete, template and revert routes go through: a freeze stops the change
// (423), a missing required comment refuses it (400), and when the
// organisation requires approval it becomes a pending change (202) holding the
// whole validated rule, applied only by a second person and only while the
// rule is still the version it was made against. Otherwise it is saved at
// once, as it always was, with the comment on its version.
//
// A route's work returns either the rule (saved) or a Response (stopped or
// submitted); withDetectionScope sends a Response as it is.

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The rule fields of a body, and its change comment beside them. */
function split(body: unknown): { input: unknown; comment: unknown } {
	if (!isRecord(body)) return { input: body, comment: undefined };
	const { [CHANGE_COMMENT_FIELD]: comment, ...input } = body;
	return { input, comment };
}

type Gate = { response: Response } | { context: ChangeContext };

async function gate(scope: DetectionScope, rawComment: unknown): Promise<Gate> {
	const [stopped, context] = await checkChange(scope.organisationId, scope.userId, rawComment);
	if (stopped) return { response: stopped };
	return { context: context! };
}

async function propose(
	scope: DetectionScope,
	input: { operation: ChangeOperation; op: "create" | "update" | "delete"; row: Row | null; fields: DetectionRuleFields | null; templateKey?: string | null; comment: string; revertOfVersion?: number }
): Promise<Response> {
	const before = input.row ? fieldsOf(input.row) : null;
	const diff = diffValues(before ? ruleSnapshot(before) : null, input.fields ? ruleSnapshot(input.fields) : null);
	try {
		const pending = await submitChange({
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			targetType: "detection_rule",
			targetId: input.row?.id ?? "",
			operation: input.operation,
			revertOfVersion: input.revertOfVersion ?? null,
			title: input.fields?.name ?? input.row?.name ?? "",
			payload: JSON.stringify({ op: input.op, ...(input.fields ? { fields: input.fields } : {}), ...(input.templateKey ? { templateKey: input.templateKey } : {}) }),
			baseHash: input.row ? ruleHash(input.row) : NEW_RULE_HASH,
			diff,
			authorUserId: scope.userId,
			comment: input.comment,
		});
		// The author is the viewer: they may withdraw it, never approve it.
		const viewer = { kind: "user" as const, userId: scope.userId, organisationId: scope.organisationId, roleKey: "", permissions: scope.permissions };
		return submittedResponse(pending, viewer, { data: null });
	} catch (err) {
		if (err instanceof ChangeControlError) throw new DetectionError(err.message, err.status);
		throw err;
	}
}

export async function createRuleChange(scope: DetectionScope, body: unknown, templateKey: string | null = null): Promise<DetectionRuleView | Response> {
	const { input, comment } = split(body);
	const fields = parseRuleFor(scope, input);
	const checked = await gate(scope, comment);
	if ("response" in checked) return checked.response;
	if (checked.context.control.requireApproval) {
		return propose(scope, { operation: "create", op: "create", row: null, fields, templateKey, comment: checked.context.comment });
	}
	return createDetectionRule(scope, fields, templateKey, { comment: checked.context.comment });
}

export async function updateRuleChange(scope: DetectionScope, id: string, body: unknown): Promise<DetectionRuleView | Response> {
	const { input, comment } = split(body);
	const row = await findRow(scope.databaseConfigId, id);
	const before = fieldsOf(row);
	const fields = parseRuleFor(scope, input, before ?? undefined);
	const checked = await gate(scope, comment);
	if ("response" in checked) return checked.response;
	if (checked.context.control.requireApproval) {
		return propose(scope, { operation: "update", op: "update", row, fields, comment: checked.context.comment });
	}
	return updateDetectionRule(scope, id, fields, { comment: checked.context.comment });
}

export async function deleteRuleChange(scope: DetectionScope, id: string, body: unknown): Promise<{ id: string } | Response> {
	const { comment } = split(body);
	const row = await findRow(scope.databaseConfigId, id);
	const checked = await gate(scope, comment);
	if ("response" in checked) return checked.response;
	if (checked.context.control.requireApproval) {
		return propose(scope, { operation: "delete", op: "delete", row, fields: null, comment: checked.context.comment });
	}
	return deleteDetectionRule(scope, id);
}

/**
 * One click to enable a template: the rule made from it is switched on, or
 * made (switched on) the first time — each as a change like any other.
 */
export async function enableTemplateChange(scope: DetectionScope, body: unknown): Promise<DetectionRuleView | Response> {
	const m = getMessage();
	const key = isRecord(body) ? body.key : undefined;
	const comment = isRecord(body) ? body[CHANGE_COMMENT_FIELD] : undefined;
	const template = isTemplateKey(key) ? detectionTemplate(key) : undefined;
	if (!template) throw new DetectionError(m.DETECTION_TEMPLATE_NOT_FOUND, 404);
	if (!template.available) throw new DetectionError(m.DETECTION_TEMPLATE_UNAVAILABLE, 409);
	const existing = await prisma.detectionRule.findFirst({ where: { databaseConfigId: scope.databaseConfigId, templateKey: template.key }, select: { id: true } });
	if (existing) return updateRuleChange(scope, existing.id, { enabled: true, [CHANGE_COMMENT_FIELD]: comment });
	const { key: templateKey, requires: _requires, available: _available, ...fields } = template;
	return createRuleChange(scope, { ...fields, actions: fields.actions ?? DEFAULT_ACTIONS, enabled: true, [CHANGE_COMMENT_FIELD]: comment }, templateKey);
}

/**
 * Restores a rule to an earlier version: that version's rule, validated as a
 * save would be (and over signals the caller may read), as a change of its
 * own — or a pending one when approval is required.
 */
export async function revertRuleChange(scope: DetectionScope, id: string, body: unknown): Promise<DetectionRuleView | Response> {
	const m = getMessage();
	if (!isRecord(body)) throw new DetectionError(m.MALFORMED_INPUTS, 400);
	const version = body.version;
	if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > 1_000_000) throw new DetectionError(m.MALFORMED_INPUTS, 400);
	const row = await findRow(scope.databaseConfigId, id);
	const stored = await prisma.detectionRuleVersion.findFirst({ where: { ruleId: row.id, version } });
	if (!stored) throw new DetectionError(m.DETECTION_VERSION_NOT_FOUND, 404);
	const [err, fields] = parseRuleInput(stored.snapshot);
	if (err || !fields) throw new DetectionError(m.DETECTION_VERSION_NO_LONGER_VALID, 409);
	parseRuleFor(scope, fields);
	const checked = await gate(scope, body[CHANGE_COMMENT_FIELD]);
	if ("response" in checked) return checked.response;
	if (checked.context.control.requireApproval) {
		return propose(scope, { operation: "revert", op: "update", row, fields, comment: checked.context.comment, revertOfVersion: version });
	}
	const view = await updateDetectionRule(scope, id, fields, { comment: checked.context.comment, change: "reverted" });
	return view ?? toView(row);
}
