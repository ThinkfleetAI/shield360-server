import { isVerdict } from "@/lib/platform/response-rules/judge";
import { ACTIVE_OUTCOMES, ENFORCING_ACTIONS, type ResponseActionView, type ResponseSettingsView } from "@/lib/platform/response-rules/shared";
import { SCC_LIMITS, type SccQueueItem, type SccQueueKind } from "@/lib/platform/security-command/shared";

// SHIELD: Security command center — "Needs a decision". Pure.
//
//   pending      a rule's challenge or block that waits for approval
//                (approve / reject: the response rules' own route)
//   ai_below     the AI judge said attack, but below the organisation's
//                auto-block threshold, so nothing was enforced
//   would_block  a rule in monitor mode would have challenged or blocked
//
// The last two are approved by a person's own block (TTL, guardrails) or
// dismissed; either takes the record off the queue (its reason is set) and
// never changes what it recorded. A target with a challenge or block in force
// is not asked about again.

/** Reasons a command-center decision leaves on a record. */
export const QUEUE_DECIDED = ["dismissed", "approved"] as const;

export function queueKindOf(a: ResponseActionView, settings: Pick<ResponseSettingsView, "aiThreshold">): SccQueueKind | null {
	if (a.outcome === "pending_approval") return "pending";
	if (a.targetKind !== "client_ip" || a.reason !== null) return null;
	if (a.outcome !== "monitored" && a.outcome !== "alerted") return null;
	const v = a.aiVerdict;
	if (isVerdict(v) && v.isAttack && v.confidence < settings.aiThreshold) return "ai_below";
	if (a.outcome === "monitored" && ENFORCING_ACTIONS.includes(a.intended)) return "would_block";
	return null;
}

export function decisionQueue(actions: readonly ResponseActionView[], settings: Pick<ResponseSettingsView, "aiThreshold">, now = Date.now()): SccQueueItem[] {
	const enforced = new Set(actions.filter((a) => ACTIVE_OUTCOMES.includes(a.outcome) && (!a.expiresAt || Date.parse(a.expiresAt) > now)).map((a) => a.target));
	const seen = new Set<string>();
	const out: SccQueueItem[] = [];
	const sorted = [...actions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	for (const a of sorted) {
		const kind = queueKindOf(a, settings);
		if (!kind) continue;
		if (kind !== "pending" && enforced.has(a.target)) continue;
		const key = `${kind}\u0001${a.targetKind}\u0001${a.target}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const v = isVerdict(a.aiVerdict) ? a.aiVerdict : null;
		out.push({
			id: a.id,
			kind,
			ruleName: a.ruleName,
			targetKind: a.targetKind,
			target: a.target,
			trigger: a.trigger,
			intended: a.intended,
			observed: a.observed,
			threshold: a.threshold,
			windowSeconds: a.windowSeconds,
			confidence: v ? v.confidence : null,
			category: v ? v.category : null,
			createdAt: a.createdAt,
		});
	}
	const order: Record<SccQueueKind, number> = { pending: 0, ai_below: 1, would_block: 2 };
	return out.sort((a, b) => order[a.kind] - order[b.kind] || b.createdAt.localeCompare(a.createdAt)).slice(0, SCC_LIMITS.queue);
}
