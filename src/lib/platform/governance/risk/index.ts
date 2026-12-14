import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { toCsv } from "@/lib/platform/collector/spend-export";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { consoleLog } from "@/utils/log";
import { getScoreThreshold, listRiskRows, toView } from "./records";
import { violationsByAsset, type ViolationSignal } from "./rules";
import { DEFAULT_SCORE_THRESHOLD, scoreAsset, type AssetScore, type LinkedRisk, type ScoredAsset } from "./score";
import { readViolationSignals } from "./signals";
import {
	RISK_CATEGORIES,
	RISK_STATUSES,
	isLive,
	type AiRiskView,
	type RiskFilters,
	type RiskHeatMap,
	type RiskLevel,
	type RiskSummary,
} from "./types";

// The AI risk register for one database config: its risks, the summary and
// the 5×5 heat map the page shows, the export, and each inventory asset's
// score worked out from the risks linked to it and what was observed.

const DAY_MS = 86_400_000;

export type RiskRegister = {
	generatedAt: string;
	summary: RiskSummary;
	heatMap: RiskHeatMap;
	risks: AiRiskView[];
	owners: string[];
	scoreThreshold: number;
};

export function summariseRisks(risks: AiRiskView[], now = new Date()): RiskSummary {
	const live = risks.filter((r) => isLive(r.status));
	const soon = now.getTime() + 30 * DAY_MS;
	return {
		total: risks.length,
		open: risks.filter((r) => r.status === "open").length,
		treating: risks.filter((r) => r.status === "treating").length,
		accepted: risks.filter((r) => r.status === "accepted").length,
		closed: risks.filter((r) => r.status === "closed").length,
		highOrCritical: live.filter((r) => r.level === "high" || r.level === "critical").length,
		unowned: live.filter((r) => !r.owner).length,
		overdueReview: live.filter((r) => r.reviewDate && Date.parse(r.reviewDate) < now.getTime()).length,
		acceptanceExpiringSoon: risks.filter((r) => r.status === "accepted" && r.acceptanceExpiresAt && Date.parse(r.acceptanceExpiresAt) <= soon).length,
		observed: live.filter((r) => r.source !== "manual").length,
	};
}

/**
 * SHIELD: the register as control evidence (controls/checks.ts risks.managed):
 * of the live risks, those without an owner, past their review date, high or
 * critical with no treatment chosen, or whose acceptance lapsed.
 */
export function registerEvidence(risks: AiRiskView[], now = new Date()) {
	const live = risks.filter((r) => isLive(r.status));
	return {
		total: risks.length,
		live: live.length,
		unowned: live.filter((r) => !r.owner.trim()).length,
		overdueReview: live.filter((r) => r.reviewDate && Date.parse(r.reviewDate) < now.getTime()).length,
		untreatedHigh: live.filter((r) => (r.level === "high" || r.level === "critical") && !r.treatment).length,
		acceptanceLapsed: live.filter((r) => r.acceptanceLapsed).length,
	};
}

/** Live risks on the grid: heatMap[likelihood - 1][impact - 1]. */
export function heatMap(risks: AiRiskView[]): RiskHeatMap {
	const grid = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]);
	for (const r of risks) if (isLive(r.status)) grid[r.likelihood - 1][r.impact - 1] += 1;
	return grid;
}

export function filterRisks(risks: AiRiskView[], filters: RiskFilters): AiRiskView[] {
	const owner = filters.owner?.trim().toLowerCase();
	const q = filters.q?.trim().toLowerCase();
	return risks.filter((r) => {
		if (filters.status === "live" ? !isLive(r.status) : filters.status && r.status !== filters.status) return false;
		if (filters.category && r.category !== filters.category) return false;
		if (filters.level === "high_plus" ? r.level !== "high" && r.level !== "critical" : filters.level && r.level !== filters.level) return false;
		if (filters.review === "overdue" && !(r.reviewDate && Date.parse(r.reviewDate) < Date.now())) return false;
		if (filters.source === "manual" && r.source !== "manual") return false;
		if (filters.source === "auto" && r.source === "manual") return false;
		if (owner) {
			const own = r.owner.toLowerCase();
			if (owner === "unassigned" ? !!own : !own.includes(owner)) return false;
		}
		if (filters.asset && !r.assetKeys.includes(filters.asset)) return false;
		if (q && !r.title.toLowerCase().includes(q) && !r.description.toLowerCase().includes(q)) return false;
		return true;
	});
}

/** Worst first, then the most recently changed. */
export const byScore = (a: AiRiskView, b: AiRiskView) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt);

export async function getRiskRegister(tenantId: string, now = new Date()): Promise<RiskRegister> {
	const [rows, scoreThreshold] = await Promise.all([listRiskRows(tenantId), getScoreThreshold(tenantId)]);
	const risks = rows.map((row) => toView(row, now)).sort(byScore);
	return {
		generatedAt: now.toISOString(),
		summary: summariseRisks(risks, now),
		heatMap: heatMap(risks),
		risks,
		owners: Array.from(new Set(risks.map((r) => r.owner).filter(Boolean))).sort((a, b) => a.localeCompare(b)),
		scoreThreshold,
	};
}

// ---------------------------------------------------------------- filters

const MAX_FILTER = 200;
const LEVELS: RiskLevel[] = ["low", "medium", "high", "critical"];

/** Reads `?status=&category=&level=&source=&owner=&asset=&q=`; an unknown value is refused, not ignored. */
export function parseRiskFilters(params: URLSearchParams): [string | null, RiskFilters | null] {
	const m = getMessage();
	const filters: RiskFilters = {};
	const value = (name: string) => {
		const raw = params.get(name);
		return raw === null || raw.trim() === "" ? undefined : raw.trim();
	};
	const status = value("status");
	if (status) {
		if (status !== "live" && !(RISK_STATUSES as readonly string[]).includes(status)) return [m.RISK_INVALID_FILTER("status"), null];
		filters.status = status as RiskFilters["status"];
	}
	const category = value("category");
	if (category) {
		if (!(RISK_CATEGORIES as readonly string[]).includes(category)) return [m.RISK_INVALID_FILTER("category"), null];
		filters.category = category as RiskFilters["category"];
	}
	const level = value("level");
	if (level) {
		if (level !== "high_plus" && !(LEVELS as string[]).includes(level)) return [m.RISK_INVALID_FILTER("level"), null];
		filters.level = level as RiskLevel | "high_plus";
	}
	const review = value("review");
	if (review) {
		if (review !== "overdue") return [m.RISK_INVALID_FILTER("review"), null];
		filters.review = review;
	}
	const source = value("source");
	if (source) {
		if (source !== "manual" && source !== "auto") return [m.RISK_INVALID_FILTER("source"), null];
		filters.source = source;
	}
	const asset = value("asset");
	if (asset) {
		if (!isAssetKey(asset)) return [m.RISK_INVALID_FILTER("asset"), null];
		filters.asset = asset;
	}
	for (const name of ["owner", "q"] as const) {
		const text = value(name);
		if (text === undefined) continue;
		if (text.length > MAX_FILTER) return [m.RISK_INVALID_FILTER(name), null];
		filters[name] = text;
	}
	return [null, filters];
}

// ---------------------------------------------------------------- export

export const RISK_EXPORT_FORMATS = ["csv", "json"] as const;
export type RiskExportFormat = (typeof RISK_EXPORT_FORMATS)[number];

/** The register as auditors receive it: one row per risk, with what was observed and what was decided. */
export function risksCsv(risks: AiRiskView[]): string {
	const header = [
		"risk_id",
		"title",
		"category",
		"likelihood",
		"impact",
		"score",
		"level",
		"status",
		"treatment",
		"treatment_plan",
		"owner",
		"review_date",
		"assets",
		"source",
		"evidence_count",
		"evidence_first",
		"evidence_last",
		"evidence_link",
		"accepted_at",
		"acceptance_expires_at",
		"acceptance_rationale",
		"acceptance_lapsed",
		"created_at",
		"updated_at",
		"closed_at",
		"description",
	];
	const rows = risks.map((r) => [
		r.id,
		r.title,
		r.category,
		r.likelihood,
		r.impact,
		r.score,
		r.level,
		r.status,
		r.treatment ?? "",
		r.treatmentPlan,
		r.owner,
		r.reviewDate ?? "",
		r.assetKeys.join("; "),
		r.source,
		r.evidence?.count ?? "",
		r.evidence?.first ?? "",
		r.evidence?.last ?? "",
		r.evidence?.link ?? "",
		r.acceptedAt ?? "",
		r.acceptanceExpiresAt ?? "",
		r.acceptanceRationale,
		r.acceptanceLapsed ? "yes" : "no",
		r.createdAt,
		r.updatedAt,
		r.closedAt ?? "",
		r.description,
	]);
	return toCsv([header, ...rows]);
}

// ---------------------------------------------------------------- asset scores

export type InventoryScores = {
	scores: Map<string, AssetScore>;
	threshold: number;
	/** Inputs that could not be read; the scores are worked out without them. */
	unavailable: string[];
};

/** Each asset's live risks, by asset key. */
export function risksByAsset(risks: Pick<AiRiskView, "assetKeys" | "likelihood" | "impact" | "status">[]): Map<string, LinkedRisk[]> {
	const out = new Map<string, LinkedRisk[]>();
	for (const r of risks) {
		if (!isLive(r.status)) continue;
		for (const key of r.assetKeys) out.set(key, [...(out.get(key) ?? []), { likelihood: r.likelihood, impact: r.impact, status: r.status }]);
	}
	return out;
}

/** Scores worked out from inputs already read. Pure. */
export function scoreAssets(assets: ScoredAsset[], risks: Map<string, LinkedRisk[]>, violations: ViolationSignal[], threshold: number): Map<string, AssetScore> {
	const counts = violationsByAsset(violations, new Set(assets.map((a) => a.key)));
	return new Map(assets.map((a) => [a.key, scoreAsset(a, risks.get(a.key) ?? [], counts.get(a.key), threshold)]));
}

/**
 * Every inventory asset's score in one database config. Reads the live risks
 * and the last 30 days of violations; when either cannot be read the scores
 * are worked out without it, and it is named in `unavailable`.
 */
export async function scoreInventory(tenantId: string, assets: InventoryAsset[], now = new Date()): Promise<InventoryScores> {
	const unavailable: string[] = [];
	const readRisks = async () =>
		prisma.aiRisk.findMany({ where: { databaseConfigId: tenantId, status: { in: ["open", "treating"] } }, select: { assetKeys: true, likelihood: true, impact: true, status: true }, take: 5000 });
	const [risks, violations, threshold] = await Promise.all([
		readRisks().catch((err: unknown) => {
			consoleLog(`Risk register could not be read for scoring: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			unavailable.push("risks");
			return [];
		}),
		readViolationSignals(tenantId, now).catch(() => ({ signals: [] as ViolationSignal[], unavailable: ["violations"] })),
		getScoreThreshold(tenantId).catch(() => DEFAULT_SCORE_THRESHOLD),
	]);
	unavailable.push(...violations.unavailable.map((source) => `violations:${source}`));
	const linked = risksByAsset(risks.map((r) => ({ ...r, status: r.status as AiRiskView["status"] })));
	return { scores: scoreAssets(assets, linked, violations.signals, threshold), threshold, unavailable };
}
