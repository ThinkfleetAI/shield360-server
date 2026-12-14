// SHIELD: NAIC AI system register — the inherent risk tier. Pure, so the
// screens, the routes, the export and the tests all tier the same way.
//
// The Supplement asks for the company's own risk assessment, with inherent
// risk (before controls) shown explicitly. This is a transparent default the
// company can override per system, with a reason:
//
//   1. A combination that the Supplement singles out makes a system high:
//      a direct consumer impact decided without a person (automation, or
//      actions taken without approval), a material financial impact that is
//      automated or cannot be undone, or a direct consumer impact on
//      sensitive data that the system automates or augments.
//   2. Otherwise each factor adds points; 9 or more is high, 4 or more is
//      moderate, anything less is low.
//
// Financial materiality is the estimated exposure against the organisation's
// threshold when both are known, else what the profile records.

import type { AiSystemSummary, RiskMethodology, RiskTier, SystemProfile, TierReason, TierResult } from "./types";

export const HIGH_POINTS = 9;
export const MODERATE_POINTS = 4;

const POINTS = {
	consumer_direct: 3,
	role_automate: 3,
	role_augment: 2,
	role_support: 0,
	autonomy_unbounded: 3,
	autonomy_bounded: 1,
	reversibility_irreversible: 2,
	reversibility_hard: 1,
	volume_high: 2,
	volume_moderate: 1,
	financial_material: 3,
	data_sensitive: 2,
	data_consumer: 1,
	vendor_critical: 2,
	vendor_partial: 1,
} as const;

type TierInput = Pick<SystemProfile, "directConsumerImpact" | "decisionRole" | "materialFinancialImpact" | "tiering">;

/** Whether the financial impact is material: the exposure against the threshold when both are known, else as recorded. */
export function financialMateriality(profile: Pick<SystemProfile, "materialFinancialImpact" | "tiering">, methodology: Pick<RiskMethodology, "materialityAmount"> | null): TierResult["material"] {
	const exposure = profile.tiering?.financialExposure;
	const threshold = methodology?.materialityAmount;
	if (typeof exposure === "number" && Number.isFinite(exposure) && typeof threshold === "number" && Number.isFinite(threshold) && threshold > 0) {
		return { value: exposure >= threshold, basis: "threshold" };
	}
	if (profile.materialFinancialImpact === true || profile.materialFinancialImpact === false) return { value: profile.materialFinancialImpact, basis: "recorded" };
	return { value: null, basis: null };
}

export function computeInherentRisk(profile: TierInput, methodology: Pick<RiskMethodology, "materialityAmount"> | null): TierResult {
	const answers = profile.tiering ?? ({} as Partial<TierInput["tiering"]>);
	const reasons: TierReason[] = [];
	const add = (code: keyof typeof POINTS) => {
		if (POINTS[code] > 0) reasons.push({ code, points: POINTS[code] });
	};
	const missing: string[] = [];
	const unanswered: string[] = [];

	const consumer = profile.directConsumerImpact;
	if (consumer === null || consumer === undefined) missing.push("directConsumerImpact");
	else if (consumer) add("consumer_direct");

	const role = profile.decisionRole;
	if (!role) missing.push("decisionRole");
	else add(`role_${role}` as keyof typeof POINTS);

	const material = financialMateriality(profile, methodology);
	if (material.value === null) missing.push("materialFinancialImpact");
	else if (material.value) add("financial_material");

	if (!answers.autonomy) unanswered.push("autonomy");
	else if (answers.autonomy !== "none") add(`autonomy_${answers.autonomy}` as keyof typeof POINTS);
	if (!answers.reversibility) unanswered.push("reversibility");
	else if (answers.reversibility !== "reversible") add(`reversibility_${answers.reversibility}` as keyof typeof POINTS);
	if (!answers.volume) unanswered.push("volume");
	else if (answers.volume !== "low") add(`volume_${answers.volume}` as keyof typeof POINTS);
	if (!answers.dataSensitivity) unanswered.push("dataSensitivity");
	else if (answers.dataSensitivity !== "none") add(`data_${answers.dataSensitivity}` as keyof typeof POINTS);
	if (!answers.vendorDependence) unanswered.push("vendorDependence");
	else if (answers.vendorDependence !== "none") add(`vendor_${answers.vendorDependence}` as keyof typeof POINTS);

	const points = reasons.reduce((sum, r) => sum + r.points, 0);
	if (missing.length) return { tier: null, points, reasons, missing, unanswered, material };

	// The combinations that make a system high whatever the points.
	const triggers: string[] = [];
	if (consumer && role === "automate") triggers.push("trigger_consumer_automated");
	if (consumer && answers.autonomy === "unbounded") triggers.push("trigger_consumer_autonomous");
	if (material.value && (role === "automate" || answers.reversibility === "irreversible")) triggers.push("trigger_financial_automated");
	if (consumer && answers.dataSensitivity === "sensitive" && (role === "automate" || role === "augment")) triggers.push("trigger_consumer_sensitive");

	const tier: RiskTier = triggers.length || points >= HIGH_POINTS ? "high" : points >= MODERATE_POINTS ? "moderate" : "low";
	return { tier, points, reasons: [...triggers.map((code) => ({ code, points: 0 })), ...reasons], missing, unanswered, material };
}

/** The tier reported: the analyst's override when there is one, else the inherent tier. */
export function effectiveRisk(profile: Pick<SystemProfile, "riskOverride">, inherent: RiskTier | null): RiskTier | null {
	return profile.riskOverride ?? inherent;
}

/** What the inventory carries for an asset with a profile. */
export function summarise(profile: SystemProfile, methodology: Pick<RiskMethodology, "materialityAmount"> | null): AiSystemSummary {
	const inherent = computeInherentRisk(profile, methodology).tier;
	return {
		registered: profile.registered,
		kind: profile.kind,
		productionStatus: profile.productionStatus,
		operationAreas: profile.operationAreas,
		linesOfBusiness: profile.linesOfBusiness,
		modelTypes: profile.modelTypes,
		decisionRole: profile.decisionRole,
		directConsumerImpact: profile.directConsumerImpact,
		materialFinancialImpact: financialMateriality(profile, methodology).value,
		parentKey: profile.parentKey,
		vendorKey: profile.vendorKey,
		version: profile.version,
		implementationDate: profile.implementationDate,
		inherentRisk: inherent,
		effectiveRisk: effectiveRisk(profile, inherent),
		residualRisk: profile.residualRisk,
		overridden: !!profile.riskOverride,
	};
}

/** In production by the register's own account: a hand-registered entry counts as in use. */
export const inProduction = (summary: Pick<AiSystemSummary, "productionStatus"> | null | undefined) => summary?.productionStatus === "production";
