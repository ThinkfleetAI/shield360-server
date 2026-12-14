import type { SecurityRule } from "@/lib/security/rules/model";
import { sourceMatches } from "@/lib/security/rules/evaluate";
import type { Guard, RuleForDecision } from "@/lib/platform/response-rules/decide";
import type { ResponseOutcome } from "@/lib/platform/response-rules/shared";
import type { Env, RecordedAnomaly } from "@/lib/behavior/traffic/learn";
import type { ProtectRecord, ProtectSubject } from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — protecting with what the engine learned.
//
// The rules engine holds the condition: a rule whose threat is
// `abnormal_behavior` (subject client or route, a minimum confidence) with
// action monitor, challenge or block, scoped like any rule by apps, paths and
// source. When the learner records an anomaly, the first enabled such rule
// that covers it decides:
//
//   1. no rule covers it            nothing happens (the anomaly is shown)
//   2. below the rule's confidence  recorded as skipped (below_confidence)
//   3. nothing to act on            a route anomaly without one dominant new
//                                   network: skipped (no_target)
//   4. the response rules' own path decide.ts with its guardrails: the
//                                   environment's and Edge's allow lists,
//                                   private, loopback and reserved addresses,
//                                   networks wider than /24 (/48), addresses
//                                   people used the console from; a cooldown
//                                   per network; a TTL (60 minutes); undo on
//                                   the response rules page; an audit record
//
// Monitor by default, twice over: a monitor rule only records; a challenge or
// block rule also only records ("monitored", with what it would have done)
// until the organisation turns on BehaviorProtectSettings.autoAct. The
// minimum confidence is never under 0.8 (model.ts), and confidence already
// folds in how long the subject has been learned and how often people said
// its alarms were wrong (score.ts). Anomaly alone never blocks.
//
// A challenge or block is a response action (response_actions), so Edge
// receives it with its next policy read exactly like a response rule's, and
// the existing "block everywhere" fan-out can pick it up from there.

export const PROTECT_TTL_MINUTES = 60;
export const PROTECT_COOLDOWN_MINUTES = 60;
export const PROTECT_RULE_PREFIX = "behavior:";
export const PROTECT_TRIGGER = "abnormal_behavior";

const segmentMatch = (path: string, prefix: string) => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);

/** The route part of a route subject's key ("edge|app|/route"). */
export const routeOf = (key: string) => key.split("|").slice(2).join("|");

/** The anomaly's subject as the rule names it, or null for subjects no rule covers. */
const subjectOf = (a: RecordedAnomaly): ProtectSubject | null => (a.subjectKind === "client" ? "client" : a.subjectKind === "route" ? "route" : null);

/** The first enabled anomaly rule that covers this anomaly, or null. */
export function matchingRule(rules: SecurityRule[], a: RecordedAnomaly): (SecurityRule & { threat: { kind: "abnormal_behavior" } }) | null {
	const subject = subjectOf(a);
	if (!subject) return null;
	const top = a.subjectKind === "client" ? Object.entries(a.observation.facets?.route ?? {}).sort((x, y) => y[1] - x[1])[0]?.[0] : undefined;
	const path = a.subjectKind === "route" ? routeOf(a.subjectKey) : top ? top.slice(top.indexOf(" ") + 1) : "";
	const country = Object.entries(a.observation.facets?.country ?? {}).sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
	const asn = Number(Object.entries(a.observation.facets?.asn ?? {}).sort((x, y) => y[1] - x[1])[0]?.[0]) || null;
	const network = a.blockTarget;
	for (const rule of rules) {
		if (!rule.enabled || rule.threat.kind !== "abnormal_behavior" || rule.threat.subject !== subject) continue;
		if (rule.target.apps.length && !rule.target.apps.includes(a.app)) continue;
		if (rule.target.paths.length && !rule.target.paths.some((p) => segmentMatch(path, p))) continue;
		const sample = { app: a.app, path, method: "", ip: network ? network.split("/")[0] : null, country, asn };
		if (!sourceMatches(rule.source, sample)) continue;
		return rule as SecurityRule & { threat: { kind: "abnormal_behavior" } };
	}
	return null;
}

export type ProtectPlan =
	| { kind: "none" }
	| { kind: "skip"; record: ProtectRecord }
	| { kind: "decide"; rule: RuleForDecision; target: string; observed: number; minConfidence: number };

/** What protect does with one anomaly, before the guardrails. Pure. */
export function planProtect(rules: SecurityRule[], a: RecordedAnomaly, autoAct: boolean): ProtectPlan {
	const rule = matchingRule(rules, a);
	if (!rule) return { kind: "none" };
	const base = { ruleId: rule.id, action: rule.action.type, responseActionId: null };
	if (a.confidence < rule.threat.minConfidence) return { kind: "skip", record: { ...base, outcome: "skipped", reason: "below_confidence" } };
	if (!a.blockTarget) return { kind: "skip", record: { ...base, outcome: "skipped", reason: "no_target" } };
	const acts = rule.action.type === "block" || rule.action.type === "challenge";
	return {
		kind: "decide",
		target: a.blockTarget,
		observed: a.confidence,
		minConfidence: rule.threat.minConfidence,
		rule: {
			id: `${PROTECT_RULE_PREFIX}${rule.id}`,
			name: rule.name,
			// Monitor until the organisation lets anomaly rules act by themselves.
			mode: acts && autoAct ? "enforce" : "monitor",
			trigger: PROTECT_TRIGGER as RuleForDecision["trigger"],
			groupBy: "client_ip",
			threshold: rule.threat.minConfidence,
			windowSeconds: Math.max(60, Math.round((a.windowEnd - a.windowStart) / 1000)),
			action: rule.action.type === "block" ? "block" : rule.action.type === "challenge" ? "challenge" : "alert",
			blockTtlMinutes: PROTECT_TTL_MINUTES,
			cooldownMinutes: PROTECT_COOLDOWN_MINUTES,
			requireApproval: false,
		},
	};
}

/** Anyone else who wants anomalies as they are recorded (a rogue score, a firewall fan-out). In-process; a failing subscriber is ignored. */
export type AnomalySubscriber = (env: Env, anomalies: RecordedAnomaly[]) => Promise<void> | void;
const subscribers = new Set<AnomalySubscriber>();
export function subscribeAnomalies(fn: AnomalySubscriber): () => void {
	subscribers.add(fn);
	return () => subscribers.delete(fn);
}
export async function notifySubscribers(env: Env, anomalies: RecordedAnomaly[]): Promise<void> {
	for (const fn of subscribers) await Promise.resolve(fn(env, anomalies)).catch(() => undefined);
}

export type ProtectDeps = {
	rules(databaseConfigId: string): Promise<SecurityRule[]>;
	autoAct(organisationId: string): Promise<boolean>;
	guard(env: Env, now: Date): Promise<Guard>;
	lastActionAt(databaseConfigId: string, ruleId: string, target: string): Promise<Date | null>;
	/** Writes the response action (and audits it, and tells Edge); its id. */
	act(env: Env, rule: RuleForDecision, target: string, observed: number, outcome: ResponseOutcome, action: string, reason: string | null, decidedBy: "rule" | "person", now: Date, summary: Record<string, number>): Promise<string>;
	record(databaseConfigId: string, anomalyId: string, record: ProtectRecord, blocked: boolean): Promise<void>;
};

/** The protect hook: runs for every anomaly the learner records. Never throws. */
export async function protectAnomalies(env: Env, anomalies: RecordedAnomaly[], deps: ProtectDeps, now = new Date()): Promise<void> {
	const candidates = anomalies.filter((a) => a.subjectKind === "client" || a.subjectKind === "route");
	if (!candidates.length) return;
	let rules: SecurityRule[];
	try {
		rules = (await deps.rules(env.databaseConfigId)).filter((r) => r.enabled && r.threat.kind === "abnormal_behavior");
	} catch {
		return;
	}
	if (!rules.length) return;
	const autoAct = await deps.autoAct(env.organisationId).catch(() => false);
	const { decide, inCooldown } = await import("@/lib/platform/response-rules/decide");
	let guard: Guard | null = null;
	for (const a of candidates) {
		try {
			const plan = planProtect(rules, a, autoAct);
			if (plan.kind === "none") continue;
			if (plan.kind === "skip") {
				await deps.record(env.databaseConfigId, a.id, plan.record, false);
				continue;
			}
			if (inCooldown(await deps.lastActionAt(env.databaseConfigId, plan.rule.id, plan.target), plan.rule.cooldownMinutes, now)) continue;
			guard ??= await deps.guard(env, now);
			const decision = decide({ rule: plan.rule, row: { target: plan.target, metrics: {}, summary: {}, labels: {} }, observed: plan.observed }, guard, { aiAutoBlock: false, aiThreshold: 1, aiActions: [] }, null);
			const summary = { requests: a.observation.count, score: Math.round(a.score * 100), confidence: Math.round(a.confidence * 100) };
			const id = await deps.act(env, plan.rule, plan.target, plan.observed, decision.outcome, decision.action, decision.reason, "rule", now, summary);
			const blocked = decision.outcome === "blocked" || decision.outcome === "challenged";
			await deps.record(env.databaseConfigId, a.id, { ruleId: plan.rule.id.slice(PROTECT_RULE_PREFIX.length), outcome: decision.outcome, action: decision.action, reason: decision.reason, responseActionId: id }, blocked);
		} catch {
			// One anomaly's failure never stops the others, nor the learner.
		}
	}
}
