import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emitAlertEvent, type AlertEventInput } from "@/lib/alerts/emit";
import { diffValues } from "@/lib/platform/change-control/diff";
import { getChangeControl } from "@/lib/platform/change-control/settings";
import { submitChange } from "@/lib/platform/change-control/store";
import { checkComment, freezeStops } from "@/lib/platform/change-control/types";
import { consoleLog } from "@/utils/log";
import { BUCKETS, isVariationKey, validateFlag } from "./engine";
import { FlagError } from "./errors";
import { definitionOf } from "./parse";
import { auditFlagUpdate, fieldsOf, findRow, flagHash, snapshotOf, writeFlagUpdate } from "./store";
import { FLAG_ACTION_KINDS, type AutomaticOutcome, type FlagAction, type FlagFields } from "./types";

// SHIELD: feature flags — changes nobody clicked: a scheduled rollout step, or
// an automation a budget threshold or a detection rule set off. They go
// through the same change control as a person's change, as the person who
// set them up (the schedule's or automation's author):
//
//   a freeze that stops the author   -> nothing changes ("frozen"); an alert says so
//   approval required                -> a pending change for a second person ("pending"); an alert says so
//   otherwise                        -> written now, a version and an audit record ("applied"); an alert says so
//
// The comment on the version names the source. An archived flag, or an action
// the flag can no longer take (a variation that was removed), is refused
// ("failed") and alerted rather than half-applied.

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** An action from a request body, or the reason it is not one. Checked against the flag when it is known. */
export function parseFlagAction(raw: unknown, variations?: string[]): FlagAction | null {
	if (!isRecord(raw) || !(FLAG_ACTION_KINDS as readonly string[]).includes(String(raw.kind))) return null;
	const known = (v: unknown) => isVariationKey(v) && (!variations || variations.includes(v));
	if (raw.kind === "on" || raw.kind === "off") return { kind: raw.kind };
	if (raw.kind === "serve") {
		if (!known(raw.variation)) return null;
		if (raw.everyone !== undefined && typeof raw.everyone !== "boolean") return null;
		return { kind: "serve", variation: raw.variation as string, ...(raw.everyone ? { everyone: true } : {}) };
	}
	if (!Array.isArray(raw.weights) || !raw.weights.length || raw.weights.length > 20) return null;
	const weights: { variation: string; weight: number }[] = [];
	let total = 0;
	for (const w of raw.weights) {
		if (!isRecord(w) || !known(w.variation) || weights.some((x) => x.variation === w.variation)) return null;
		if (typeof w.weight !== "number" || !Number.isInteger(w.weight) || w.weight < 0 || w.weight > BUCKETS) return null;
		weights.push({ variation: w.variation as string, weight: w.weight });
		total += w.weight;
	}
	return total === BUCKETS ? { kind: "rollout", weights } : null;
}

/** The flag with the action applied. A rollout keeps the fallthrough's bucketing attribute. */
export function applyAction(fields: FlagFields, action: FlagAction): FlagFields {
	if (action.kind === "on") return { ...fields, on: true };
	if (action.kind === "off") return { ...fields, on: false };
	if (action.kind === "serve") return { ...fields, rules: action.everyone ? [] : fields.rules, fallthrough: { variation: action.variation } };
	const current = fields.fallthrough as { rollout?: { bucketBy?: string } };
	const bucketBy = current.rollout?.bucketBy;
	return { ...fields, fallthrough: { rollout: { ...(bucketBy ? { bucketBy } : {}), weights: action.weights.map((w) => ({ ...w })) } } };
}

export type AutomaticChange = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	flagId: string;
	authorUserId: string;
	action: FlagAction;
	source: "schedule" | "budget" | "detection";
	sourceId: string;
	/** The version comment and the alert's body: what set it off. */
	reason: string;
	/** Same key, same alert: a retried run counts on the open one. */
	dedupeKey: string;
};

export type AutomaticResult = { outcome: AutomaticOutcome; version?: number; pendingChangeId?: string; note?: string };

export type AutomaticDeps = { emit?: (input: AlertEventInput) => Promise<unknown>; now?: Date };

/** Applies one automatic change through change control. Never throws: the outcome says what happened. */
export async function applyAutomaticFlagChange(change: AutomaticChange, deps: AutomaticDeps = {}): Promise<AutomaticResult> {
	const m = getMessage();
	const emit = deps.emit ?? emitAlertEvent;
	let flagKey = "";
	const alert = async (result: AutomaticResult) => {
		const severity = result.outcome === "applied" || result.outcome === "unchanged" ? "info" : "warning";
		if (result.outcome === "unchanged") return;
		await emit({
			organisationId: change.organisationId,
			projectId: change.projectId,
			databaseConfigId: change.databaseConfigId,
			kind: result.outcome === "applied" ? "feature_flag.changed_automatically" : "feature_flag.automatic_change_held",
			severity,
			title: m.FLAG_AUTOMATIC_ALERT_TITLE(flagKey || change.flagId, result.outcome),
			body: [change.reason, result.note].filter(Boolean).join(" "),
			link: "/feature-flags",
			dedupeKey: `${change.dedupeKey}:${result.outcome}`,
			attributes: { flag: flagKey, source: change.source, outcome: result.outcome, ...(result.version ? { version: result.version } : {}) },
		}).catch(() => undefined);
	};
	try {
		const row = await findRow(change.databaseConfigId, change.flagId);
		flagKey = row.key;
		if (row.archived) {
			const result: AutomaticResult = { outcome: "failed", note: m.FLAG_ARCHIVED_READ_ONLY };
			await alert(result);
			return result;
		}
		const current = fieldsOf(row);
		const known = current.variations.map((v) => v.key);
		const action = parseFlagAction(change.action, known);
		if (!action) {
			const result: AutomaticResult = { outcome: "failed", note: m.FLAG_AUTOMATIC_ACTION_INVALID };
			await alert(result);
			return result;
		}
		const next = applyAction(current, action);
		if (validateFlag(definitionOf(next, row.salt)).length) {
			const result: AutomaticResult = { outcome: "failed", note: m.FLAG_AUTOMATIC_ACTION_INVALID };
			await alert(result);
			return result;
		}
		if (JSON.stringify(snapshotOf(next)) === JSON.stringify(snapshotOf(current))) return { outcome: "unchanged" };

		const control = await getChangeControl(change.organisationId);
		if (freezeStops(control.freeze, change.authorUserId, deps.now)) {
			const result: AutomaticResult = { outcome: "frozen", note: control.freeze.reason ? m.CHANGE_FREEZE_ACTIVE_WITH_REASON(control.freeze.reason) : m.CHANGE_FREEZE_ACTIVE };
			await alert(result);
			return result;
		}
		const comment = checkComment(change.reason.slice(0, 1000), control.commentMode);
		const text = comment.ok ? comment.comment : change.reason.slice(0, 1000);
		if (control.requireApproval) {
			const pending = await submitChange({
				organisationId: change.organisationId,
				projectId: change.projectId,
				databaseConfigId: change.databaseConfigId,
				targetType: "feature_flag",
				targetId: row.id,
				operation: "update",
				title: current.name || current.key,
				payload: JSON.stringify({ op: "update", fields: next, change: "updated" }),
				baseHash: flagHash(row),
				diff: diffValues(snapshotOf(current), snapshotOf(next)),
				authorUserId: change.authorUserId,
				comment: text,
			});
			const result: AutomaticResult = { outcome: "pending", pendingChangeId: pending.id, note: m.FLAG_AUTOMATIC_PENDING_NOTE };
			await alert(result);
			return result;
		}
		const written = await writeFlagUpdate(prisma, { databaseConfigId: change.databaseConfigId, userId: change.authorUserId }, row, next, { comment: text });
		if (!written) return { outcome: "unchanged" };
		await auditFlagUpdate({ databaseConfigId: change.databaseConfigId, projectId: change.projectId }, row, written, { automatic: change.source, sourceId: change.sourceId });
		const result: AutomaticResult = { outcome: "applied", version: written.version };
		await alert(result);
		return result;
	} catch (err) {
		const note = err instanceof FlagError ? err.message : m.FLAG_AUTOMATIC_FAILED;
		if (!(err instanceof FlagError)) consoleLog(`Automatic flag change ${change.source}:${change.sourceId} failed: ${err instanceof Error ? err.name : "error"}`);
		const result: AutomaticResult = { outcome: "failed", note };
		await alert(result);
		return result;
	}
}

/** A short text of an action, for comments, alerts and the screens. */
export function describeAction(action: FlagAction): string {
	const m = getMessage();
	if (action.kind === "on") return m.FLAG_ACTION_ON;
	if (action.kind === "off") return m.FLAG_ACTION_OFF;
	if (action.kind === "serve") return action.everyone ? m.FLAG_ACTION_SERVE_EVERYONE(action.variation) : m.FLAG_ACTION_SERVE(action.variation);
	return m.FLAG_ACTION_ROLLOUT(action.weights.map((w) => `${w.variation} ${w.weight / 1000}%`).join(", "));
}
