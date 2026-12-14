import { getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models";
import { toCsv } from "@/lib/platform/collector/spend-export";
import getMessage from "@/constants/messages";
import { assembleInventory, filterAssets, summarise } from "./assemble";
import { loadRecords } from "./records";
import { LOOKBACK_DAYS, readInventorySources } from "./sources";
import { LIFECYCLE_STATES } from "./lifecycle/model";
import { AI_CLASS_FILTERS, PRESENCES } from "./installed";
import { ASSET_STATUSES, ASSET_TYPES, RISK_RATINGS, type InventoryAsset, type InventoryFilters, type InventoryReport } from "./types";
// SHIELD: NAIC AI system register — profiles, the tier filter and the export's columns.
import { inventoryProfiles, type ProfileView } from "@/lib/platform/governance/ai-systems";
import { RISK_TIERS } from "@/lib/platform/governance/ai-systems/types";
import { consoleLog } from "@/utils/log";

const distinct = (values: string[]) => Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b));

// The AI inventory for one database config: what the sources say, the
// approved list's answer for each asset, and what people recorded about it.

export async function getInventory(tenantId: string, now = new Date()): Promise<InventoryReport> {
	const [policy, records, sources, profiles] = await Promise.all([
		getApprovedModelsPolicy(tenantId),
		loadRecords(tenantId),
		readInventorySources(tenantId, now),
		// SHIELD: NAIC AI system register — the inventory still shows when the register cannot be read.
		inventoryProfiles(tenantId).catch((err) => {
			consoleLog(`AI system register could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			return undefined;
		}),
	]);
	const assets = assembleInventory(sources.input, policy, records, now, profiles);
	return {
		generatedAt: now.toISOString(),
		lookbackDays: LOOKBACK_DAYS,
		policyEnabled: policy.enabled,
		summary: summarise(assets),
		assets,
		unavailable: sources.unavailable,
		vendors: distinct(assets.map((a) => a.vendor)),
		owners: distinct(assets.map((a) => a.record?.owner ?? "")),
	};
}

/** The report narrowed by the filters; the summary still counts the whole register. */
export function applyFilters(report: InventoryReport, filters: InventoryFilters): InventoryReport {
	return { ...report, assets: filterAssets(report.assets, filters) };
}

/** An asset's row in the list: the counts, not the names behind them. */
export function listRow(asset: InventoryAsset) {
	// SHIELD: AI software inventory — the installs name people and machines too; the list counts them.
	const { people, machines, evidence, installs, ...rest } = asset;
	return {
		...rest,
		peopleCount: people.length,
		machineCount: machines.length,
		sources: Array.from(new Set(evidence.map((e) => e.source))),
		installCount: installs?.length ?? 0,
	};
}

/**
 * SHIELD: auditor access — a list row for an external Auditor: the counts of
 * people and machines, without the asset's usage (requests, tokens, time).
 */
export function auditorListRow(asset: InventoryAsset) {
	const { usage: _usage, ...rest } = listRow(asset);
	return rest;
}

/**
 * SHIELD: evidence packages — an asset without spend evidence (a connector's
 * billed amount). A package carries counts, never names or costs.
 */
export function withoutSpendEvidence(asset: InventoryAsset): InventoryAsset {
	return { ...asset, evidence: asset.evidence.filter((e) => e.unit !== "amount") };
}

// ---------------------------------------------------------------- filters

const MAX_FILTER = 200;

/** Reads `?type=&status=&risk=&owner=&vendor=&q=&score=&lifecycle=`; an unknown value is refused, not ignored. */
export function parseInventoryFilters(params: URLSearchParams): [string | null, InventoryFilters | null] {
	const m = getMessage();
	const filters: InventoryFilters = {};
	const value = (name: string) => {
		const raw = params.get(name);
		return raw === null || raw.trim() === "" ? undefined : raw.trim();
	};
	const type = value("type");
	if (type) {
		if (!(ASSET_TYPES as readonly string[]).includes(type)) return [m.INVENTORY_INVALID_FILTER("type"), null];
		filters.type = type as InventoryFilters["type"];
	}
	const status = value("status");
	if (status) {
		if (!(ASSET_STATUSES as string[]).includes(status)) return [m.INVENTORY_INVALID_FILTER("status"), null];
		filters.status = status as InventoryFilters["status"];
	}
	const risk = value("risk");
	if (risk) {
		if (risk !== "unrated" && !(RISK_RATINGS as readonly string[]).includes(risk)) return [m.INVENTORY_INVALID_FILTER("risk"), null];
		filters.risk = risk as InventoryFilters["risk"];
	}
	// SHIELD: the risk score's band.
	const score = value("score");
	if (score) {
		if (!["low", "medium", "high"].includes(score)) return [m.INVENTORY_INVALID_FILTER("score"), null];
		filters.score = score as InventoryFilters["score"];
	}
	// SHIELD: inventory lifecycle — the lifecycle state.
	const lifecycle = value("lifecycle");
	if (lifecycle) {
		if (!(LIFECYCLE_STATES as readonly string[]).includes(lifecycle)) return [m.INVENTORY_INVALID_FILTER("lifecycle"), null];
		filters.lifecycle = lifecycle as InventoryFilters["lifecycle"];
	}
	// SHIELD: AI software inventory — installed, seen in use, or installed only.
	const presence = value("presence");
	if (presence) {
		if (!(PRESENCES as string[]).includes(presence)) return [m.INVENTORY_INVALID_FILTER("presence"), null];
		filters.presence = presence as InventoryFilters["presence"];
	}
	// SHIELD: AI tools, or applications with AI built in.
	const aiClass = value("aiClass");
	if (aiClass) {
		if (!(AI_CLASS_FILTERS as readonly string[]).includes(aiClass)) return [m.INVENTORY_INVALID_FILTER("aiClass"), null];
		filters.aiClass = aiClass as InventoryFilters["aiClass"];
	}
	// SHIELD: drill-down (C12) — the unreviewed and expired-decision tiles.
	const review = value("review");
	if (review) {
		if (review !== "unreviewed" && review !== "expired") return [m.INVENTORY_INVALID_FILTER("review"), null];
		filters.review = review;
	}
	// SHIELD: NAIC AI system register — the risk tier reported, or untiered.
	const tier = value("tier");
	if (tier) {
		if (tier !== "untiered" && !(RISK_TIERS as readonly string[]).includes(tier)) return [m.INVENTORY_INVALID_FILTER("tier"), null];
		filters.tier = tier as InventoryFilters["tier"];
	}
	for (const name of ["owner", "vendor", "q"] as const) {
		const text = value(name);
		if (text === undefined) continue;
		if (text.length > MAX_FILTER) return [m.INVENTORY_INVALID_FILTER(name), null];
		filters[name] = text;
	}
	return [null, filters];
}

// ---------------------------------------------------------------- export

export const EXPORT_FORMATS = ["csv", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** The register as auditors receive it: one row per asset, every field that says what it is and what was decided. */
/**
 * SHIELD: NAIC AI system register — the columns the NAIC AI Risk Evaluation
 * Supplement asks of an inventory (Exhibit A) and of a high-risk model
 * (Exhibit C), from each asset's profile. Operation areas and model types are
 * written in the Supplement's own wording.
 */
export const SYSTEM_CSV_HEADER = [
	"naic_kind",
	"registered_by_hand",
	"parent_system",
	"description",
	"operation_areas",
	"lines_of_business",
	"model_types",
	"agentic_objectives",
	"agentic_actions_without_approval",
	"decision_role",
	"direct_consumer_impact",
	"consumer_impact_detail",
	"material_financial_impact",
	"financial_impact_basis",
	"financial_statement_effect",
	"version",
	"implementation_date",
	"production_status",
	"development",
	"system_vendor",
	"purchased",
	"built_for_company",
	"modifiable",
	"training",
	"limitations",
	"model_risks",
	"human_in_the_loop",
	"high_volume",
	"error_handling",
	"inherent_risk",
	"inherent_risk_reasons",
	"risk_override",
	"risk_override_reason",
	"reported_risk",
	"residual_risk",
	"residual_rationale",
];

const yesNo = (value: boolean | null | undefined) => (value === true ? "yes" : value === false ? "no" : "");

export function systemCsvCells(profile: ProfileView | undefined): (string | number)[] {
	if (!profile) return SYSTEM_CSV_HEADER.map(() => "");
	const m = getMessage();
	return [
		profile.kind,
		profile.registered ? "yes" : "no",
		profile.parentKey ?? "",
		profile.description,
		profile.operationAreas.map((a) => m.NAIC_OPERATION_AREA_LABELS[a] || a).join("; "),
		profile.linesOfBusiness.join("; "),
		profile.modelTypes.map((t) => m.NAIC_MODEL_TYPE_LABELS[t] || t).join("; "),
		profile.agenticObjectives,
		profile.agenticActions,
		profile.decisionRole ?? "",
		yesNo(profile.directConsumerImpact),
		profile.consumerImpactDetail,
		yesNo(profile.inherent.material.value),
		profile.financialImpactBasis,
		profile.financialStatementEffect,
		profile.version,
		profile.implementationDate ?? "",
		profile.productionStatus ?? "",
		profile.development ?? "",
		profile.vendorKey || profile.vendorName,
		yesNo(profile.purchased),
		yesNo(profile.builtForCompany),
		yesNo(profile.modifiable),
		profile.training ?? "",
		profile.limitations,
		profile.modelRisks,
		yesNo(profile.humanInLoop),
		profile.tiering.volume ? yesNo(profile.tiering.volume === "high") : "",
		profile.errorHandling,
		profile.inherent.tier ?? "",
		profile.inherent.reasons.map((r) => r.code).join("; "),
		profile.riskOverride ?? "",
		profile.riskOverrideReason,
		profile.effectiveRisk ?? "",
		profile.residualRisk ?? "",
		profile.residualRationale,
	];
}

export function inventoryCsv(report: InventoryReport, scores?: Map<string, { score: number }>, profiles?: Map<string, ProfileView>): string {
	const header = [
		"asset_key",
		"type",
		"name",
		"vendor",
		"status",
		"approval",
		"outside_approved_list",
		"owner",
		"business_owner",
		"purpose",
		"use_case",
		"decided_at",
		"conditions",
		"decision_expires_at",
		"decision_expired",
		"risk_rating",
		"risk_rationale",
		// SHIELD: the risk score worked out on read (risk/score.ts).
		"risk_score",
		"reviewed_at",
		"notes",
		"active",
		"first_seen",
		"last_seen",
		"people",
		"machines",
		"reported_users",
		"responses",
		"tokens",
		"seconds",
		"requests",
		"calls",
		"evidence",
		"key_issues",
		"access_findings",
		"detected_at",
		// SHIELD: NAIC AI system register (only when the register was read).
		...(profiles ? SYSTEM_CSV_HEADER : []),
	];
	const rows = report.assets.map((a) => [
		a.key,
		a.type,
		a.name,
		a.vendor,
		a.status,
		a.approval,
		a.outside.map((o) => (o.model ? `${o.vendor}/${o.model}` : o.vendor)).join("; "),
		a.record?.owner ?? "",
		a.record?.businessOwner ?? "",
		a.record?.purpose ?? "",
		a.record?.useCase ?? "",
		a.record?.decidedAt ?? "",
		a.record?.conditions ?? "",
		a.record?.decisionExpiresAt ?? "",
		a.decisionExpired ? "yes" : "no",
		a.record?.riskRating ?? "",
		a.record?.riskRationale ?? "",
		scores?.get(a.key)?.score ?? "",
		a.record?.reviewedAt ?? "",
		a.record?.notes ?? "",
		a.active ? "yes" : "no",
		a.firstSeen ?? "",
		a.lastSeen ?? "",
		a.people.length,
		a.machines.length,
		a.reportedUsers,
		a.usage.responses,
		a.usage.tokens,
		a.usage.seconds,
		a.usage.requests,
		a.usage.calls,
		a.evidence.map((e) => `${e.source}:${e.name} ${e.count} ${e.unit}`).join("; "),
		(a.findings.keyIssues ?? []).join("; "),
		a.findings.accessFindings ?? "",
		a.record?.detectedAt ?? "",
		...(profiles ? systemCsvCells(profiles.get(a.key)) : []),
	]);
	return toCsv([header, ...rows]);
}
