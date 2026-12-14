import type { SecurityRule } from "@/lib/security/rules/model";
import { toSubjectView } from "@/lib/behavior/traffic/provider";
import { getAutoAct, getLearnState, listAnomalies, listPatterns, listProfiles } from "@/lib/behavior/traffic/store";
import { ANOMALY_SEVERITY_RANK, PROTECT_CONFIDENCE, type LearnedOverview, type ProtectSubject, type ProtectView } from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — what the Learned behavior view shows, for the
// caller's current environment (the route has authorized it): anomalies
// ranked by severity, apps and agents with their learning status and
// predictions, behaviors to label, the protect rule and how the last run went.

/** The id of the rule the view's protect control writes, per subject. */
export const protectRuleId = (subject: ProtectSubject) => `behavior-protect-${subject}`;

export function protectViewOf(rules: SecurityRule[], autoAct: boolean): ProtectView {
	const rule = rules.find((r) => r.id === protectRuleId("client") && r.threat.kind === "abnormal_behavior");
	if (!rule || !rule.enabled || rule.threat.kind !== "abnormal_behavior") return { mode: "off", minConfidence: PROTECT_CONFIDENCE.default, autoAct, ruleId: rule?.id ?? null };
	const mode = rule.action.type === "block" ? "block" : rule.action.type === "challenge" ? "challenge" : "monitor";
	return { mode, minConfidence: rule.threat.minConfidence, autoAct, ruleId: rule.id };
}

export async function readOverview(scope: { databaseConfigId: string; organisationId: string }, opts: { enabled: boolean; canManage: boolean }, now = Date.now()): Promise<LearnedOverview> {
	const [state, anomalies, apps, patterns, autoAct, rules] = await Promise.all([
		getLearnState(scope.databaseConfigId),
		listAnomalies(scope.databaseConfigId, { statuses: ["open", "investigating", "blocked"], since: new Date(now - 7 * 86_400_000), limit: 200 }),
		listProfiles(scope.databaseConfigId, ["app", "agent", "client_type"], 150),
		listPatterns(scope.databaseConfigId, { limit: 100 }),
		getAutoAct(scope.organisationId).catch(() => false),
		import("@/lib/security/rules/store").then(({ getRuleSet }) => getRuleSet(scope.databaseConfigId).then((s) => s.set.rules)).catch(() => [] as SecurityRule[]),
	]);
	const subjects = apps.map((s) => toSubjectView(s, now, state.gaps));
	const ranked = [...anomalies].sort((a, b) => ANOMALY_SEVERITY_RANK[b.severity] - ANOMALY_SEVERITY_RANK[a.severity] || b.score - a.score || b.windowEnd.localeCompare(a.windowEnd));
	return {
		generatedAt: new Date(now).toISOString(),
		enabled: opts.enabled,
		canManage: opts.canManage,
		run: { at: state.edgeUntil ? new Date(state.edgeUntil).toISOString() : null, sources: state.status },
		learning: {
			subjects: subjects.length,
			ready: subjects.filter((s) => s.learning.phase === "ready").length,
			daysLearned: subjects.reduce((m, s) => Math.max(m, s.learning.daysLearned), 0),
			targetDays: subjects[0]?.learning.targetDays ?? 7,
		},
		anomalies: ranked,
		subjects,
		patterns,
		protect: protectViewOf(rules, autoAct),
	};
}
