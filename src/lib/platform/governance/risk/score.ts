import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { isLive, riskScore, type RiskStatus } from "./types";

// An inventory asset's risk score, 0–100, worked out on every read from what
// the register already knows about it. Nothing is stored: the score moves as
// soon as the behaviour behind it does.
//
// Each factor adds points up to its own cap, and the total is capped at 100,
// so the breakdown always adds up to the score shown (before the cap) and
// says why. The factors, most weight first:
//
//   status            rejected and still used 30 (rejected, not seen 10),
//                     outside the approved list 20, under review 8, not
//                     covered by the list 4, approved by exception 2
//   linked risks      the worst live risk linked to the asset, likelihood ×
//                     impact × 0.8, plus 2 for each other live one; at most 25
//   violations        in the last 30 days: 4 a critical one, 2 a warning,
//                     1 for every two informational; at most 20
//   risk rating       recorded high 15, medium 8, low 2; not rated (in use) 4
//   unused access     5 a finding from the access review; at most 10
//   key hygiene       per issue on the key: owner disabled 8, no known owner
//                     or not in the directory 5, stale 3, never used 2; at most 10
//   decision lapsed   8 when a recorded decision has expired
//   no owner          5 for an asset in use that nobody owns

export const SCORE_MAX = 100;
export const DEFAULT_SCORE_THRESHOLD = 70;

export const SCORE_FACTORS = [
	"status",
	"linked_risks",
	"violations",
	"risk_rating",
	"unused_access",
	"key_hygiene",
	"decision_lapsed",
	"no_owner",
] as const;
export type ScoreFactorId = (typeof SCORE_FACTORS)[number];

export type ScoreFactor = {
	id: ScoreFactorId;
	points: number;
	/** What the points were counted from, for the breakdown's words. */
	detail: Record<string, string | number>;
};

export type ScoreLevel = "low" | "medium" | "high";

export type AssetScore = { score: number; level: ScoreLevel; factors: ScoreFactor[] };

/** Violations in the last 30 days attributed to the asset, by severity. */
export type SeverityCounts = { critical: number; warning: number; info: number };

export const NO_VIOLATIONS: SeverityCounts = { critical: 0, warning: 0, info: 0 };

export type LinkedRisk = { likelihood: number; impact: number; status: RiskStatus };

export type ScoredAsset = Pick<InventoryAsset, "key" | "status" | "active" | "decisionExpired" | "record" | "findings">;

const STATUS_POINTS: Record<string, number> = {
	not_approved: 20,
	under_review: 8,
	not_covered: 4,
	exception: 2,
	approved: 0,
	retired: 0,
};

const RATING_POINTS: Record<string, number> = { high: 15, medium: 8, low: 2 };

const KEY_ISSUE_POINTS: Record<string, number> = {
	"owner-disabled": 8,
	unowned: 5,
	"owner-not-in-directory": 5,
	stale: 3,
	"never-used": 2,
};

export function scoreLevel(score: number, threshold = DEFAULT_SCORE_THRESHOLD): ScoreLevel {
	if (score >= threshold) return "high";
	if (score >= 40) return "medium";
	return "low";
}

export function scoreAsset(
	asset: ScoredAsset,
	risks: LinkedRisk[] = [],
	violations: SeverityCounts = NO_VIOLATIONS,
	threshold = DEFAULT_SCORE_THRESHOLD
): AssetScore {
	const factors: ScoreFactor[] = [];
	const add = (id: ScoreFactorId, points: number, detail: ScoreFactor["detail"]) => {
		if (points > 0) factors.push({ id, points: Math.round(points), detail });
	};

	const status = asset.status;
	add("status", status === "rejected" ? (asset.active ? 30 : 10) : (STATUS_POINTS[status] ?? 0), { status, active: asset.active ? 1 : 0 });

	const live = risks.filter((r) => isLive(r.status)).map((r) => riskScore(r.likelihood, r.impact));
	if (live.length) {
		const worst = Math.max(...live);
		add("linked_risks", Math.min(25, Math.round(worst * 0.8) + 2 * (live.length - 1)), { count: live.length, worst });
	}

	const v = violations;
	if (v.critical || v.warning || v.info) {
		add("violations", Math.min(20, 4 * v.critical + 2 * v.warning + Math.floor(v.info / 2)), { critical: v.critical, warning: v.warning, info: v.info });
	}

	const rating = asset.record?.riskRating;
	if (rating) add("risk_rating", RATING_POINTS[rating] ?? 0, { rating });
	else if (asset.active && status !== "retired") add("risk_rating", 4, { rating: "unrated" });

	const access = asset.findings?.accessFindings ?? 0;
	if (access > 0) add("unused_access", Math.min(10, 5 * access), { count: access });

	const issues = asset.findings?.keyIssues ?? [];
	if (issues.length) {
		add("key_hygiene", Math.min(10, issues.reduce((sum, issue) => sum + (KEY_ISSUE_POINTS[issue] ?? 2), 0)), { issues: issues.join(", "), count: issues.length });
	}

	if (asset.decisionExpired) add("decision_lapsed", 8, { status: asset.record?.statusOverride ?? "" });

	if (asset.active && status !== "retired" && !asset.record?.owner) add("no_owner", 5, {});

	const score = Math.min(SCORE_MAX, factors.reduce((sum, f) => sum + f.points, 0));
	return { score, level: scoreLevel(score, threshold), factors: factors.sort((a, b) => b.points - a.points) };
}

/**
 * Which assets are above the threshold now, and which of them were not at
 * the previous scan: each upward crossing is raised once, and an asset that
 * drops back below and rises again is raised again.
 */
export function thresholdCrossings(scores: Map<string, number>, previouslyAbove: readonly string[], threshold: number): { above: string[]; crossed: string[] } {
	const before = new Set(previouslyAbove);
	const above = Array.from(scores.entries())
		.filter(([, score]) => score >= threshold)
		.map(([key]) => key)
		.sort();
	return { above, crossed: above.filter((key) => !before.has(key)) };
}
