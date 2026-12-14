// SHIELD: security journey — the recommendations, the scoring and the shapes
// the page, its routes and the managed report share. Pure and client-safe.
//
// Every recommendation is derived from what the environment really runs (the
// engine, engine.ts, reads facts read.ts gathered) and checks itself on every
// read: nobody ticks a box. A person may only dismiss one, with a reason, or
// assign it; both are recorded and audited.
//
// The scoring is deliberately plain so anyone can redo it by hand:
//
//   weight      high impact 3, medium 2, low 1.
//   score       per category and overall: the weight of recommendations that
//               are done, over the weight of those that apply. Not applicable
//               and dismissed ones are left out of both; one that could not
//               be checked counts as not done (nothing is claimed unseen).
//   resolved    done, not applicable, or dismissed with a reason.
//   tiers       Starter to begin with. Bronze when every Bronze
//               recommendation is resolved and every category scores at least
//               25; Silver when Bronze and Silver are resolved and every
//               category scores 50; Gold when all are resolved and every
//               category scores 80. A category with nothing that applies has
//               no score and does not hold a tier back.
//   milestones  one per tier: delivered when all its recommendations are
//               resolved, in progress when any is done, dismissed, partly
//               done or assigned, upcoming otherwise.

import { RED_TEAM_PATH } from "@/lib/red-team/links";
import { PLAYBOOKS_PATH } from "@/lib/security/automation/links";
// SHIELD: threat intel in Rules — the recommendation opens the Threat intel tab.
import { threatIntelHref } from "@/lib/security/rules/view";
import { SECURITY_RULES_PATH } from "@/lib/security/rules/view";
import { VULNERABILITIES_PATH } from "@/lib/security/vulnerabilities/links";
import { EDGE_INSTANCES_PATH, RASP_RULES_PATH, WAF_RASP_PATH, WAF_RULES_PATH } from "@/lib/security/waf-rasp-links";

export const SECURITY_JOURNEY_PATH = "/security/journey";
export const SECURITY_JOURNEY_API = "/api/security/journey";
export const journeyItemApi = (id: string) => `${SECURITY_JOURNEY_API}/${encodeURIComponent(id)}`;
export const journeyCommentsApi = (id: string) => `${journeyItemApi(id)}/comments`;

/** Who may read the journey (the provider role holds it), and who may dismiss or assign. */
export const JOURNEY_READ_ACCESS = "risk.read";
export const JOURNEY_MANAGE_ACCESS = "policies.manage";
/** A monitoring provider's staff member comments with the permission they report findings with. */
export const JOURNEY_PROVIDER_COMMENT_ACCESS = "managed_findings.create";

export const JOURNEY_CATEGORIES = ["visibility", "protection", "detection", "governance"] as const;
export type JourneyCategory = (typeof JOURNEY_CATEGORIES)[number];

export const JOURNEY_LEVELS = ["bronze", "silver", "gold"] as const;
export type JourneyLevel = (typeof JOURNEY_LEVELS)[number];
export const JOURNEY_TIERS = ["starter", ...JOURNEY_LEVELS] as const;
export type JourneyTier = (typeof JOURNEY_TIERS)[number];

export const JOURNEY_EFFORTS = ["low", "medium", "high"] as const;
export type JourneyEffort = (typeof JOURNEY_EFFORTS)[number];
export const JOURNEY_IMPACTS = ["low", "medium", "high"] as const;
export type JourneyImpact = (typeof JOURNEY_IMPACTS)[number];

export const IMPACT_WEIGHT: Record<JourneyImpact, number> = { high: 3, medium: 2, low: 1 };
/** The lowest score every category must reach for a tier. */
export const TIER_FLOOR: Record<JourneyLevel, number> = { bronze: 25, silver: 50, gold: 80 };

/** done: the check passes. in_progress: partly. todo: not started. not_applicable: nothing to do here. unknown: could not be checked. */
export const JOURNEY_CHECKS = ["done", "in_progress", "todo", "not_applicable", "unknown"] as const;
export type JourneyCheck = (typeof JOURNEY_CHECKS)[number];
/** What the table shows: the check, unless a person dismissed a recommendation that is still open. */
export const JOURNEY_STATUSES = [...JOURNEY_CHECKS, "dismissed"] as const;
export type JourneyStatus = (typeof JOURNEY_STATUSES)[number];

export const JOURNEY_MILESTONE_STATES = ["delivered", "in_progress", "upcoming"] as const;
export type JourneyMilestoneState = (typeof JOURNEY_MILESTONE_STATES)[number];

export const JOURNEY_RECOMMENDATION_IDS = [
	"visibility.first_app",
	"visibility.sdk_all_apps",
	"visibility.host_agent",
	"visibility.connectors_healthy",
	"protection.edge_deployed",
	"protection.edge_all_apps",
	"protection.waf_block",
	"protection.kev_protected",
	"protection.sdk_block",
	"protection.promote_verified_patches",
	"detection.alert_channel",
	"detection.response_rules",
	"detection.threat_intel",
	"detection.playbook",
	"detection.red_team",
	"governance.retention_reviewed",
	"governance.sso_enforced",
	"governance.siem_export",
] as const;
export type JourneyRecommendationId = (typeof JOURNEY_RECOMMENDATION_IDS)[number];
export const isRecommendationId = (value: unknown): value is JourneyRecommendationId =>
	typeof value === "string" && (JOURNEY_RECOMMENDATION_IDS as readonly string[]).includes(value);

export type JourneyDefinition = {
	id: JourneyRecommendationId;
	category: JourneyCategory;
	level: JourneyLevel;
	effort: JourneyEffort;
	impact: JourneyImpact;
	/** Where in Shield360 it is done. */
	href: string;
};

export const JOURNEY_DEFINITIONS: readonly JourneyDefinition[] = [
	{ id: "visibility.first_app", category: "visibility", level: "bronze", effort: "low", impact: "high", href: "/getting-started" },
	{ id: "visibility.sdk_all_apps", category: "visibility", level: "silver", effort: "medium", impact: "high", href: WAF_RASP_PATH },
	{ id: "visibility.host_agent", category: "visibility", level: "silver", effort: "medium", impact: "medium", href: "/security/hosts" },
	{ id: "visibility.connectors_healthy", category: "visibility", level: "silver", effort: "low", impact: "medium", href: "/settings/integrations" },
	{ id: "protection.edge_deployed", category: "protection", level: "bronze", effort: "medium", impact: "high", href: EDGE_INSTANCES_PATH },
	{ id: "protection.edge_all_apps", category: "protection", level: "silver", effort: "medium", impact: "high", href: WAF_RASP_PATH },
	{ id: "protection.waf_block", category: "protection", level: "silver", effort: "low", impact: "high", href: WAF_RULES_PATH },
	{ id: "protection.kev_protected", category: "protection", level: "silver", effort: "low", impact: "high", href: VULNERABILITIES_PATH },
	{ id: "protection.sdk_block", category: "protection", level: "gold", effort: "low", impact: "high", href: RASP_RULES_PATH },
	{ id: "protection.promote_verified_patches", category: "protection", level: "gold", effort: "low", impact: "medium", href: VULNERABILITIES_PATH },
	{ id: "detection.alert_channel", category: "detection", level: "bronze", effort: "low", impact: "high", href: "/alerts/channels" },
	{ id: "detection.response_rules", category: "detection", level: "bronze", effort: "low", impact: "medium", href: SECURITY_RULES_PATH },
	{ id: "detection.threat_intel", category: "detection", level: "silver", effort: "low", impact: "medium", href: threatIntelHref() },
	{ id: "detection.playbook", category: "detection", level: "silver", effort: "medium", impact: "medium", href: PLAYBOOKS_PATH },
	{ id: "detection.red_team", category: "detection", level: "gold", effort: "medium", impact: "high", href: RED_TEAM_PATH },
	{ id: "governance.retention_reviewed", category: "governance", level: "bronze", effort: "low", impact: "low", href: "/settings/data-retention" },
	{ id: "governance.sso_enforced", category: "governance", level: "silver", effort: "medium", impact: "high", href: "/organisation/security" },
	{ id: "governance.siem_export", category: "governance", level: "gold", effort: "medium", impact: "medium", href: "/settings/integrations/siem" },
];

/** A recommendation's latest red team run counts within this many days. */
export const RED_TEAM_FRESH_DAYS = 90;
/** A host agent with no heartbeat for this long needs attention. */
export const HOST_STALE_HOURS = 24;
/** Names listed under one recommendation, at most. */
export const JOURNEY_SUBJECTS_MAX = 25;

export const DISMISS_REASON_MAX = 500;
export const COMMENT_MAX = 2000;
export const JOURNEY_COMMENTS_MAX = 200;

export type JourneyRecommendation = JourneyDefinition & {
	check: JourneyCheck;
	status: JourneyStatus;
	/** Partial progress where the check counts things (apps, hosts…). */
	progress: { done: number; total: number } | null;
	/** What is still open: app names, routes, advisories (bounded). Opens the filtered page behind it. */
	subjects: string[];
	/** More open subjects than listed. */
	moreSubjects: number;
	dismissed: { reason: string; at: string; by: string | null } | null;
	assignee: { userId: string; name: string | null; at: string } | null;
	comments: number;
};

export type JourneyCategoryScore = { category: JourneyCategory; score: number | null; done: number; applicable: number; weightDone: number; weightApplicable: number };

export type JourneyMilestone = { level: JourneyLevel; state: JourneyMilestoneState; resolved: number; total: number; ids: JourneyRecommendationId[] };

export type SecurityJourney = {
	tier: JourneyTier;
	/** The next tier and what still blocks it; null at Gold. */
	next: { tier: JourneyLevel; open: JourneyRecommendationId[]; categoriesBelowFloor: JourneyCategory[] } | null;
	score: number | null;
	categories: JourneyCategoryScore[];
	milestones: JourneyMilestone[];
	recommendations: JourneyRecommendation[];
	counts: Record<JourneyStatus, number>;
	generatedAt: string;
};

/** The page's answer: the journey and what the caller may do on it. */
export type SecurityJourneyView = SecurityJourney & {
	canManage: boolean;
	canComment: boolean;
	/** Organisation members a recommendation may be assigned to; only for those who may assign. */
	members: { userId: string; name: string }[];
};

export type JourneyComment = { id: string; author: string; provider: string | null; body: string; createdAt: string };

/** The few numbers a report needs. */
export type SecurityJourneySummary = {
	tier: JourneyTier;
	score: number | null;
	categories: { category: JourneyCategory; score: number | null }[];
	done: number;
	open: number;
	dismissed: number;
	nextTier: JourneyLevel | null;
	topOpen: { id: JourneyRecommendationId; impact: JourneyImpact; effort: JourneyEffort }[];
	generatedAt: string;
};

export function summarizeJourney(journey: SecurityJourney, topN = 5): SecurityJourneySummary {
	const open = journey.recommendations.filter((r) => r.status === "todo" || r.status === "in_progress" || r.status === "unknown");
	const order = (r: JourneyRecommendation) => -IMPACT_WEIGHT[r.impact] * 10 + JOURNEY_EFFORTS.indexOf(r.effort);
	return {
		tier: journey.tier,
		score: journey.score,
		categories: journey.categories.map((c) => ({ category: c.category, score: c.score })),
		done: journey.counts.done,
		open: open.length,
		dismissed: journey.counts.dismissed,
		nextTier: journey.next?.tier ?? null,
		topOpen: [...open]
			.sort((a, b) => order(a) - order(b))
			.slice(0, topN)
			.map((r) => ({ id: r.id, impact: r.impact, effort: r.effort })),
		generatedAt: journey.generatedAt,
	};
}

// ------------------------------------------------------------------ export

/** A CSV field, with anything a spreadsheet would run as a formula neutralised. */
export function journeyCsvField(value: string | number | null | undefined): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
	let text = value;
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function journeyCsv(header: string[], rows: (string | number | null)[][]): string {
	return "﻿" + [header, ...rows].map((row) => row.map(journeyCsvField).join(",")).join("\r\n") + "\r\n";
}
