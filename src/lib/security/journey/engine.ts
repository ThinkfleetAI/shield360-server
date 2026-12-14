// SHIELD: security journey — facts in, recommendations, scores, the tier and
// the milestones out. Pure: read.ts gathers the facts, the tests feed them by
// hand. The rules are documented in shared.ts.
//
// A fact that could not be read is null, and every recommendation that needs
// it is "unknown": it counts as not done and is never claimed.

import {
	HOST_STALE_HOURS,
	IMPACT_WEIGHT,
	JOURNEY_CATEGORIES,
	JOURNEY_DEFINITIONS,
	JOURNEY_LEVELS,
	JOURNEY_STATUSES,
	JOURNEY_SUBJECTS_MAX,
	RED_TEAM_FRESH_DAYS,
	TIER_FLOOR,
	type JourneyCategoryScore,
	type JourneyCheck,
	type JourneyDefinition,
	type JourneyLevel,
	type JourneyMilestone,
	type JourneyRecommendation,
	type JourneyRecommendationId,
	type JourneyStatus,
	type JourneyTier,
	type SecurityJourney,
} from "./shared";

/** One app as the protection overview sees it. */
export type JourneyApp = {
	name: string;
	/** The SDK's runtime protection: null where it could not be read. */
	sdk: "blocking" | "monitoring" | "off" | "not_reporting" | null;
	/** Edge in front of it: behind (reporting), not_reporting (routes, no report in 24h), none; null: unread. */
	edge: "behind" | "not_reporting" | "none" | null;
	/** Edge routes of this app whose WAF only monitors. */
	monitorRoutes: string[];
};

export type JourneyFacts = {
	apps: JourneyApp[] | null;
	edgeInstances: number | null;
	hosts: { name: string; lastHeartbeatAt: string | null }[] | null;
	/** Integrations that move data in or out, with whether each works. */
	connectors: { kind: "email" | "siem" | "threat_intel"; name: string; healthy: boolean }[] | null;
	alertChannels: { enabled: boolean; lastTestOk: boolean | null }[] | null;
	/** Open CVEs on CISA's KEV list, with the apps or hosts nothing blocks it on. */
	kev: { advisory: string; unprotected: string[] }[] | null;
	/** Virtual patches in force, and the ones a verification run proved yet still only monitor. */
	patches: { active: number; verifiedMonitoring: { advisory: string; asset: string; layer: string }[] } | null;
	thresholdRules: number | null;
	threatIntelFeeds: { enabled: boolean; ok: boolean }[] | null;
	playbooks: { enabled: boolean; dryRun: boolean }[] | null;
	redTeam: { lastCompletedAt: string | null } | null;
	sso: { samlEnabled: boolean; enforced: boolean } | null;
	retention: { chosen: boolean } | null;
	siem: { name: string; paused: boolean; failing: boolean }[] | null;
};

export type JourneyStored = {
	recommendationId: string;
	dismissedAt: Date | null;
	dismissedReason: string | null;
	dismissedByUserId: string | null;
	assigneeUserId: string | null;
	assignedAt: Date | null;
};

type Evaluated = { check: JourneyCheck; progress: { done: number; total: number } | null; subjects: string[] };

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const result = (check: JourneyCheck, subjects: string[] = [], progress: Evaluated["progress"] = null): Evaluated => ({ check, subjects, progress });
const unknown = () => result("unknown");

/** done when nothing is open, todo when nothing is done, in progress between. */
function partial(total: number, open: string[]): Evaluated {
	const done = total - open.length;
	const check: JourneyCheck = open.length === 0 ? "done" : done > 0 ? "in_progress" : "todo";
	return result(check, open, { done, total });
}

/** Each recommendation's check, from the facts. */
export function evaluateRecommendation(id: JourneyRecommendationId, f: JourneyFacts, now: Date): Evaluated {
	switch (id) {
		case "visibility.first_app":
			if (!f.apps) return unknown();
			return result(f.apps.length ? "done" : "todo");
		case "visibility.sdk_all_apps": {
			if (!f.apps) return unknown();
			if (!f.apps.length) return result("not_applicable");
			if (f.apps.some((a) => a.sdk === null)) return unknown();
			return partial(
				f.apps.length,
				f.apps.filter((a) => a.sdk === "not_reporting").map((a) => a.name)
			);
		}
		case "visibility.host_agent": {
			if (!f.hosts) return unknown();
			if (!f.hosts.length) return result("todo");
			const stale = f.hosts.filter((h) => !h.lastHeartbeatAt || now.getTime() - new Date(h.lastHeartbeatAt).getTime() > HOST_STALE_HOURS * HOUR_MS).map((h) => h.name);
			return partial(f.hosts.length, stale);
		}
		case "visibility.connectors_healthy": {
			if (!f.connectors) return unknown();
			if (!f.connectors.length) return result("not_applicable");
			return partial(
				f.connectors.length,
				f.connectors.filter((c) => !c.healthy).map((c) => c.name)
			);
		}
		case "protection.edge_deployed":
			if (f.edgeInstances === null) return unknown();
			return result(f.edgeInstances > 0 ? "done" : "todo");
		case "protection.edge_all_apps": {
			if (!f.apps) return unknown();
			if (!f.apps.length) return result("not_applicable");
			if (f.apps.some((a) => a.edge === null)) return unknown();
			return partial(
				f.apps.length,
				f.apps.filter((a) => a.edge !== "behind").map((a) => a.name)
			);
		}
		case "protection.waf_block": {
			if (!f.apps) return unknown();
			const behind = f.apps.filter((a) => a.edge === "behind");
			if (!behind.length) return result("not_applicable");
			const open = behind.filter((a) => a.monitorRoutes.length);
			const routes = open.flatMap((a) => a.monitorRoutes.map((r) => `${a.name} ${r}`));
			return { ...partial(behind.length, open.map((a) => a.name)), subjects: routes };
		}
		case "protection.kev_protected": {
			if (!f.kev) return unknown();
			if (!f.kev.length) return result("not_applicable");
			return partial(
				f.kev.length,
				f.kev.filter((k) => k.unprotected.length).map((k) => k.advisory)
			);
		}
		case "protection.sdk_block": {
			if (!f.apps) return unknown();
			const reporting = f.apps.filter((a) => a.sdk !== null && a.sdk !== "not_reporting");
			if (!reporting.length) return result("not_applicable");
			return partial(
				reporting.length,
				reporting.filter((a) => a.sdk !== "blocking").map((a) => a.name)
			);
		}
		case "protection.promote_verified_patches": {
			if (!f.patches) return unknown();
			if (!f.patches.active) return result("not_applicable");
			const open = f.patches.verifiedMonitoring.map((p) => `${p.advisory} ${p.asset} (${p.layer})`);
			return result(open.length ? "todo" : "done", open);
		}
		case "detection.alert_channel": {
			if (!f.alertChannels) return unknown();
			const enabled = f.alertChannels.filter((c) => c.enabled);
			if (!enabled.length) return result("todo");
			// A channel whose last test failed may not reach anybody.
			return result(enabled.some((c) => c.lastTestOk !== false) ? "done" : "in_progress");
		}
		case "detection.response_rules":
			if (f.thresholdRules === null) return unknown();
			return result(f.thresholdRules > 0 ? "done" : "todo");
		case "detection.threat_intel": {
			if (!f.threatIntelFeeds) return unknown();
			const enabled = f.threatIntelFeeds.filter((t) => t.enabled);
			if (!enabled.length) return result("todo");
			return result(enabled.some((t) => t.ok) ? "done" : "in_progress");
		}
		case "detection.playbook": {
			if (!f.playbooks) return unknown();
			const enabled = f.playbooks.filter((p) => p.enabled);
			if (!enabled.length) return result("todo");
			return result(enabled.some((p) => !p.dryRun) ? "done" : "in_progress");
		}
		case "detection.red_team": {
			if (!f.redTeam) return unknown();
			const last = f.redTeam.lastCompletedAt ? new Date(f.redTeam.lastCompletedAt).getTime() : NaN;
			if (!Number.isFinite(last)) return result("todo");
			return result(now.getTime() - last <= RED_TEAM_FRESH_DAYS * DAY_MS ? "done" : "in_progress");
		}
		case "governance.retention_reviewed":
			if (!f.retention) return unknown();
			return result(f.retention.chosen ? "done" : "todo");
		case "governance.sso_enforced":
			if (!f.sso) return unknown();
			return result(f.sso.samlEnabled && f.sso.enforced ? "done" : f.sso.samlEnabled ? "in_progress" : "todo");
		case "governance.siem_export": {
			if (!f.siem) return unknown();
			if (!f.siem.length) return result("todo");
			const working = f.siem.filter((s) => !s.paused && !s.failing);
			const open = f.siem.filter((s) => s.paused || s.failing).map((s) => s.name);
			return result(working.length ? "done" : "in_progress", open);
		}
	}
}

const resolvedCheck = (check: JourneyCheck) => check === "done" || check === "not_applicable";
const isResolved = (r: Pick<JourneyRecommendation, "check" | "status">) => resolvedCheck(r.check) || r.status === "dismissed";

/** Scores per category: done weight over applicable weight (dismissed and not applicable left out). */
export function categoryScores(recommendations: Pick<JourneyRecommendation, "category" | "impact" | "check" | "status">[]): JourneyCategoryScore[] {
	return JOURNEY_CATEGORIES.map((category) => {
		const counted = recommendations.filter((r) => r.category === category && r.check !== "not_applicable" && r.status !== "dismissed");
		const done = counted.filter((r) => r.check === "done");
		const weightApplicable = counted.reduce((s, r) => s + IMPACT_WEIGHT[r.impact], 0);
		const weightDone = done.reduce((s, r) => s + IMPACT_WEIGHT[r.impact], 0);
		return {
			category,
			score: weightApplicable ? Math.round((weightDone / weightApplicable) * 100) : null,
			done: done.length,
			applicable: counted.length,
			weightDone,
			weightApplicable,
		};
	});
}

export function overallScore(categories: JourneyCategoryScore[]): number | null {
	const applicable = categories.reduce((s, c) => s + c.weightApplicable, 0);
	if (!applicable) return null;
	return Math.round((categories.reduce((s, c) => s + c.weightDone, 0) / applicable) * 100);
}

const LEVEL_RANK: Record<JourneyLevel, number> = { bronze: 0, silver: 1, gold: 2 };

/** What still stands between the journey and a tier: open recommendations up to it, and categories under its floor. */
export function tierBlockers(level: JourneyLevel, recommendations: JourneyRecommendation[], categories: JourneyCategoryScore[]) {
	const open = recommendations.filter((r) => LEVEL_RANK[r.level] <= LEVEL_RANK[level] && !isResolved(r)).map((r) => r.id);
	const categoriesBelowFloor = categories.filter((c) => c.score !== null && c.score < TIER_FLOOR[level]).map((c) => c.category);
	return { open, categoriesBelowFloor };
}

export function tierOf(recommendations: JourneyRecommendation[], categories: JourneyCategoryScore[]): JourneyTier {
	let tier: JourneyTier = "starter";
	for (const level of JOURNEY_LEVELS) {
		const b = tierBlockers(level, recommendations, categories);
		if (b.open.length || b.categoriesBelowFloor.length) break;
		tier = level;
	}
	return tier;
}

export function milestonesOf(recommendations: JourneyRecommendation[]): JourneyMilestone[] {
	return JOURNEY_LEVELS.map((level) => {
		const mine = recommendations.filter((r) => r.level === level);
		const resolved = mine.filter(isResolved).length;
		// Nothing to do is not progress: only work done, dismissed, partly done or assigned moves a milestone.
		const moving = mine.some((r) => r.check === "done" || r.status === "dismissed" || (!isResolved(r) && (r.check === "in_progress" || r.assignee)));
		const state = resolved === mine.length ? "delivered" : moving ? "in_progress" : "upcoming";
		return { level, state, resolved, total: mine.length, ids: mine.map((r) => r.id) };
	});
}

/** The whole journey. `names` resolves assignee ids; `comments` counts comments per recommendation. */
export function buildJourney(
	facts: JourneyFacts,
	stored: JourneyStored[],
	now = new Date(),
	extras: { names?: Map<string, string | null>; comments?: Map<string, number> } = {}
): SecurityJourney {
	const byId = new Map(stored.map((s) => [s.recommendationId, s]));
	const recommendations: JourneyRecommendation[] = JOURNEY_DEFINITIONS.map((def: JourneyDefinition) => {
		const evaluated = evaluateRecommendation(def.id, facts, now);
		const s = byId.get(def.id);
		const dismissed = s?.dismissedAt ? { reason: s.dismissedReason ?? "", at: s.dismissedAt.toISOString(), by: s.dismissedByUserId ?? null } : null;
		// A dismissal stands only while the recommendation is open: a check that passes shows as done.
		const status: JourneyStatus = dismissed && !resolvedCheck(evaluated.check) ? "dismissed" : evaluated.check;
		return {
			...def,
			check: evaluated.check,
			status,
			progress: evaluated.progress,
			subjects: evaluated.subjects.slice(0, JOURNEY_SUBJECTS_MAX),
			moreSubjects: Math.max(0, evaluated.subjects.length - JOURNEY_SUBJECTS_MAX),
			dismissed,
			assignee: s?.assigneeUserId ? { userId: s.assigneeUserId, name: extras.names?.get(s.assigneeUserId) ?? null, at: (s.assignedAt ?? now).toISOString() } : null,
			comments: extras.comments?.get(def.id) ?? 0,
		};
	});
	const categories = categoryScores(recommendations);
	const tier = tierOf(recommendations, categories);
	const nextLevel = JOURNEY_LEVELS.find((l) => LEVEL_RANK[l] > (tier === "starter" ? -1 : LEVEL_RANK[tier])) ?? null;
	const counts = Object.fromEntries(JOURNEY_STATUSES.map((s) => [s, 0])) as Record<JourneyStatus, number>;
	for (const r of recommendations) counts[r.status] += 1;
	return {
		tier,
		next: nextLevel ? { tier: nextLevel, ...tierBlockers(nextLevel, recommendations, categories) } : null,
		score: overallScore(categories),
		categories,
		milestones: milestonesOf(recommendations),
		recommendations,
		counts,
		generatedAt: now.toISOString(),
	};
}
