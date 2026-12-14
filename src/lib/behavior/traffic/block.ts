import { emptyTarget, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import type { RuleForDecision } from "@/lib/platform/response-rules/decide";
import type { Env } from "@/lib/behavior/traffic/learn";
import { PROTECT_COOLDOWN_MINUTES, PROTECT_RULE_PREFIX, PROTECT_TRIGGER, PROTECT_TTL_MINUTES } from "@/lib/behavior/traffic/protect";
import { PROTECT_CONFIDENCE, PROTECT_MODES, type ProtectMode } from "@/lib/behavior/traffic/shared";
import { protectRuleId } from "@/lib/behavior/traffic/view";

// SHIELD: behavior learning — the view's two protect actions: "Block" on one
// anomaly (a person's decision, on the shared block path) and the protect
// control (the rules engine's anomaly rule, plus the organisation's opt-in).

export type BlockRefusal = "not_found" | "no_target" | "invalid" | "private" | "too_wide" | "caller_address" | "allow_listed" | "protected";
export type BlockResult = { ok: true; responseActionId: string; target: string; ttlMinutes: number } | { ok: false; reason: BlockRefusal };

export const MANUAL_RULE_ID = `${PROTECT_RULE_PREFIX}manual`;

/**
 * Blocks the client network of one anomaly of `env` for PROTECT_TTL_MINUTES,
 * after the same checks as approving a response rule's block. Marks the
 * anomaly blocked (which counts as confirming it).
 */
export async function blockAnomalyTarget(env: Env, anomalyId: string, userId: string, callerAddress: string | null, now = new Date()): Promise<BlockResult> {
	const [{ getAnomaly, triageAnomaly, recordProtect }, { blockRefusal }, { canonical }, { allowListed, protectionOf }, { guardFor }, { writeResponseAction }, getMessage] = await Promise.all([
		import("@/lib/behavior/traffic/store"),
		import("@/lib/platform/edge/block-address"),
		import("@/lib/platform/response-rules/shared"),
		import("@/lib/platform/response-rules/decide"),
		import("@/lib/platform/response-rules/store"),
		import("@/lib/behavior/traffic/live"),
		import("@/constants/messages").then((x) => x.default),
	]);
	const anomaly = await getAnomaly(env.databaseConfigId, anomalyId);
	if (!anomaly) return { ok: false, reason: "not_found" };
	const target = anomaly.blockTarget;
	if (!target) return { ok: false, reason: "no_target" };
	const refused = blockRefusal(target);
	if (refused) return { ok: false, reason: refused };
	if (callerAddress && !blockRefusal(callerAddress) && protectionOf(target, new Set([canonical(callerAddress)])) === "console_address") return { ok: false, reason: "caller_address" };
	const guard = await guardFor(env, now);
	if (allowListed("client_ip", target, guard.allow)) return { ok: false, reason: "allow_listed" };
	if (protectionOf(target, guard.protectedAddresses)) return { ok: false, reason: "protected" };
	const rule: RuleForDecision = {
		id: MANUAL_RULE_ID,
		name: getMessage().LB_MANUAL_RULE_NAME,
		mode: "enforce",
		trigger: PROTECT_TRIGGER as RuleForDecision["trigger"],
		groupBy: "client_ip",
		threshold: 0,
		windowSeconds: Math.max(60, Math.round((Date.parse(anomaly.windowEnd) - Date.parse(anomaly.windowStart)) / 1000)),
		action: "block",
		blockTtlMinutes: PROTECT_TTL_MINUTES,
		cooldownMinutes: PROTECT_COOLDOWN_MINUTES,
		requireApproval: false,
	};
	const summary = { score: Math.round(anomaly.score * 100), confidence: Math.round(anomaly.confidence * 100) };
	const id = await writeResponseAction(env, rule, target, anomaly.confidence, "blocked", "block", null, "person", now, summary, userId);
	await triageAnomaly(env.databaseConfigId, anomalyId, "blocked", userId, now.getTime());
	await recordProtect(env.databaseConfigId, anomalyId, { ruleId: "manual", outcome: "blocked", action: "block", reason: null, responseActionId: id });
	return { ok: true, responseActionId: id, target, ttlMinutes: PROTECT_TTL_MINUTES };
}

export type ProtectBody = { mode: ProtectMode; minConfidence: number; autoAct?: boolean };

/** The protect control's body, checked; null when anything is off. */
export function parseProtectBody(raw: unknown): ProtectBody | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const b = raw as Record<string, unknown>;
	if (Object.keys(b).some((k) => !["mode", "minConfidence", "autoAct", "confirm", "comment", "acknowledgeSignInGaps"].includes(k))) return null;
	if (typeof b.mode !== "string" || !(PROTECT_MODES as readonly string[]).includes(b.mode)) return null;
	const c = b.minConfidence === undefined ? PROTECT_CONFIDENCE.default : b.minConfidence;
	if (typeof c !== "number" || !Number.isFinite(c) || c < PROTECT_CONFIDENCE.min || c > PROTECT_CONFIDENCE.max) return null;
	if (b.autoAct !== undefined && typeof b.autoAct !== "boolean") return null;
	return { mode: b.mode as ProtectMode, minConfidence: c, ...(b.autoAct === undefined ? {} : { autoAct: b.autoAct as boolean }) };
}

/**
 * The rule set with the protect rule as the body says (added at the end,
 * changed in place, or removed for "off"); null when nothing changes.
 */
export function withProtectRule(set: SecurityRuleSet, body: ProtectBody, name: string, note: string): SecurityRuleSet | null {
	const id = protectRuleId("client");
	const existing = set.rules.find((r) => r.id === id);
	if (body.mode === "off") return existing ? { ...set, rules: set.rules.filter((r) => r.id !== id) } : null;
	const rule: SecurityRule = {
		id,
		name: existing?.name ?? name,
		enabled: true,
		threat: { kind: "abnormal_behavior", subject: "client", minConfidence: body.minConfidence },
		source: existing?.source ?? { kind: "any" },
		target: existing?.target ?? emptyTarget(),
		action: { type: body.mode },
		enforcedAt: "auto",
		note: existing?.note ?? note,
		changedAt: existing?.changedAt ?? null,
		changedByUserId: existing?.changedByUserId ?? null,
	};
	if (existing && JSON.stringify({ ...existing, changedAt: null, changedByUserId: null }) === JSON.stringify({ ...rule, changedAt: null, changedByUserId: null })) return null;
	return { ...set, rules: existing ? set.rules.map((r) => (r.id === id ? rule : r)) : [...set.rules, rule] };
}
