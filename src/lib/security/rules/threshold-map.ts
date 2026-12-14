import type { RuleForDecision } from "@/lib/platform/response-rules/decide";
import type { ResponseActionKind, ResponseRuleInput, ResponseRuleView } from "@/lib/platform/response-rules/shared";
import { emptyTarget, RULE_ID, type SecurityRule, type ThresholdTrigger } from "./model";

// SHIELD: one rules engine — a response rule and the threshold rule it became,
// field for field. Response rules were a table of their own; they are rules of
// the environment's rule set now (trigger.kind "threshold"), keeping their ids
// so their activity (response_actions.rule_id), alerts and links still point
// at them. Pure and client-safe: the import, the threshold evaluator and the
// compatibility read (GET /api/response-rules) use it.
//
//   response rule      threshold rule
//   name, enabled      name, enabled
//   trigger, filter    trigger.measure, trigger.filter
//   groupBy            trigger.per
//   threshold          trigger.count
//   windowSeconds      trigger.windowSeconds
//   mode               trigger.mode
//   blockTtlMinutes    trigger.durationMinutes
//   cooldownMinutes    trigger.cooldownMinutes
//   requireApproval    trigger.requireApproval
//   (organization AI)  trigger.aiJudge true: the organization's AI setting decides, as before
//   action             action.type (alert, challenge or block)

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type ResponseRuleRow = ResponseRuleInput & { id: string; updatedAt: Date | string; updatedByUserId?: string | null; createdByUserId?: string | null };

/** A response rule as a threshold rule; null when its id cannot be a rule id (every id Prisma made can). */
export function responseRuleAsRule(row: ResponseRuleRow): SecurityRule | null {
	if (!RULE_ID.test(row.id)) return null;
	const by = row.updatedByUserId ?? row.createdByUserId ?? null;
	const trigger: ThresholdTrigger = {
		kind: "threshold",
		measure: row.trigger,
		filter: [...(row.filter ?? [])].sort(),
		count: row.threshold,
		windowSeconds: row.windowSeconds,
		per: row.groupBy,
		mode: row.mode,
		durationMinutes: row.blockTtlMinutes,
		cooldownMinutes: row.cooldownMinutes,
		requireApproval: row.requireApproval,
		aiJudge: true,
	};
	return {
		id: row.id,
		name: row.name.trim().slice(0, 120),
		enabled: row.enabled,
		threat: { kind: "any_request" },
		source: { kind: "any" },
		target: emptyTarget(),
		action: { type: row.action },
		enforcedAt: "auto",
		note: "",
		trigger,
		changedAt: (row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt) || null,
		changedByUserId: by && USER_ID.test(by) ? by : null,
	};
}

const actionOf = (r: SecurityRule): ResponseActionKind => (r.action.type === "block" || r.action.type === "challenge" ? r.action.type : "alert");

/** A threshold rule as the response rules' engine decides on it. */
export function ruleForDecision(r: SecurityRule & { trigger: ThresholdTrigger }): RuleForDecision {
	const t = r.trigger;
	return {
		id: r.id,
		name: r.name,
		mode: t.mode,
		trigger: t.measure,
		groupBy: t.per,
		threshold: t.count,
		windowSeconds: t.windowSeconds,
		action: actionOf(r),
		blockTtlMinutes: t.durationMinutes,
		cooldownMinutes: t.cooldownMinutes,
		requireApproval: t.requireApproval,
		filter: t.filter,
		aiJudge: t.aiJudge,
		// SHIELD: threshold scope — only these apps and first path segments are counted (empty: all).
		...(r.target.apps.length ? { apps: [...r.target.apps].sort() } : {}),
		...(r.target.paths.length ? { paths: [...r.target.paths].sort() } : {}),
	};
}

/** A threshold rule in the response rules' old shape (GET /api/response-rules, kept for compatibility). */
export function ruleAsResponseView(r: SecurityRule & { trigger: ThresholdTrigger }, lastFiredAt: string | null, fallbackUpdatedAt: string | null): ResponseRuleView {
	const d = ruleForDecision(r);
	return {
		id: r.id,
		name: r.name,
		enabled: r.enabled,
		mode: d.mode,
		trigger: d.trigger,
		groupBy: d.groupBy,
		threshold: d.threshold,
		windowSeconds: d.windowSeconds,
		action: d.action,
		blockTtlMinutes: d.blockTtlMinutes,
		cooldownMinutes: d.cooldownMinutes,
		requireApproval: d.requireApproval,
		filter: d.filter ?? [],
		lastFiredAt,
		updatedAt: r.changedAt ?? fallbackUpdatedAt ?? new Date(0).toISOString(),
	};
}
