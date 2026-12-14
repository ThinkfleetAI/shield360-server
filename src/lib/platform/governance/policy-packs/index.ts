import type {
	GovernanceFinding,
	GovernancePolicyControl,
	GovernanceSeverity,
} from "@/types/governance-report";
import { euAiActPack } from "./eu-ai-act";
import { nistAiRmfPack } from "./nist-ai-rmf";
// SHIELD: NIST SI RMF 2.0 draft (public comment through 2027-02-08) — draft-gated, see DRAFT_POLICY_PACKS below.
import { nistSiRmfPack } from "./nist-si-rmf";
import { owaspAsiPack } from "./owasp-asi";
// SHIELD: ISO/IEC 42001 Annex A.
import { iso42001Pack } from "./iso-42001";
// SHIELD: developer standards — secure-development subsets.
import { nistSsdfPack } from "./nist-ssdf";
import { soc2SecureDevelopmentPack } from "./soc2";
import { iso27001SecureDevelopmentPack } from "./iso-27001";
// SHIELD: US federal AI and cybersecurity requirements (OMB, CISA).
import { usFederalAiPack } from "./us-federal-ai";
import {
	flattenPolicyPack,
	SEVERITY_RANK,
	type PolicyPack,
	type PolicyPackEntry,
} from "./types";

export type { PolicyPack, PolicyPackControl, PolicyPackEntry, PolicyPackGroup, PolicyPackSource } from "./types";
export { definePolicyPack, flattenPolicyPack, SEVERITY_RANK } from "./types";
export { nistAiRmfPack } from "./nist-ai-rmf";
export { nistSiRmfPack, NIST_SI_RMF_SOURCE } from "./nist-si-rmf"; // SHIELD: draft, see DRAFT_POLICY_PACKS
export { euAiActPack } from "./eu-ai-act";
export { owaspAsiPack } from "./owasp-asi";
export { iso42001Pack } from "./iso-42001";
export { nistSsdfPack } from "./nist-ssdf"; // SHIELD
export { soc2SecureDevelopmentPack } from "./soc2"; // SHIELD
export { iso27001SecureDevelopmentPack } from "./iso-27001"; // SHIELD
export { usFederalAiPack, US_FEDERAL_AI_SOURCES } from "./us-federal-ai"; // SHIELD

/**
 * Registry of active governance policy packs.
 *
 * ## Adding coverage
 *
 * 1. Create `policy-packs/<your-pack>.ts` that calls `definePolicyPack({...})`
 *    (or append controls to an existing framework file).
 * 2. Import the pack here and push it onto `POLICY_PACKS`.
 * 3. If you introduce a new framework id, extend `GovernancePolicyFramework`
 *    in `@/types/governance-report` and any UI that labels frameworks.
 *
 * Packs are evaluated in registry order; duplicate `framework`+`control_id`
 * pairs from later packs are skipped so overlays can refine without double
 * counting.
 */
export const POLICY_PACKS: PolicyPack[] = [
	nistAiRmfPack,
	euAiActPack,
	owaspAsiPack,
	iso42001Pack, // SHIELD
	nistSsdfPack, // SHIELD: developer standards
	soc2SecureDevelopmentPack, // SHIELD: developer standards
	iso27001SecureDevelopmentPack, // SHIELD: developer standards
	usFederalAiPack, // SHIELD: US federal (OMB, CISA)
];

/**
 * SHIELD: draft / not-yet-final frameworks. Deliberately kept OUT of the active
 * `POLICY_PACKS` above, so they never affect live scoring, Statements of
 * Applicability, evidence packages or any conformance claim. They exist so a
 * mapping is ready to flip live the day its source is finalized: move the pack
 * from here into `POLICY_PACKS` and confirm its wording against the final
 * publication. Currently: NIST SI RMF 2.0 (SP 2400-101 ipd; public comment
 * through 2027-02-08).
 */
export const DRAFT_POLICY_PACKS: PolicyPack[] = [
	nistSiRmfPack, // SHIELD: NIST SI RMF 2.0 draft
];

/** Flat control list used by the matcher (derived from `POLICY_PACKS`). */
export const GOVERNANCE_POLICY_PACK: PolicyPackEntry[] = POLICY_PACKS.flatMap(
	flattenPolicyPack
);

function maxSeverityForCategories(
	findings: GovernanceFinding[],
	categories: Set<string>
): GovernanceSeverity | null {
	let max: GovernanceSeverity | null = null;
	for (const finding of findings) {
		if (!categories.has(finding.category)) continue;
		if (
			max == null ||
			SEVERITY_RANK[finding.severity] > SEVERITY_RANK[max]
		) {
			max = finding.severity;
		}
	}
	return max;
}

/**
 * Map report findings to implicated policy controls across all registered
 * packs. Returns only controls that have at least one matching category
 * (and that satisfy optional `min_severity`).
 */
export function policyControlsForFindings(
	findings: GovernanceFinding[]
): GovernancePolicyControl[] {
	const present = new Set(findings.map((f) => f.category));
	const matched: GovernancePolicyControl[] = [];
	const seen = new Set<string>();

	for (const entry of GOVERNANCE_POLICY_PACK) {
		const hitCategories = entry.finding_categories.filter((c) =>
			present.has(c)
		);
		if (!hitCategories.length) continue;

		if (entry.min_severity) {
			const peak = maxSeverityForCategories(
				findings,
				new Set(hitCategories)
			);
			if (
				peak == null ||
				SEVERITY_RANK[peak] < SEVERITY_RANK[entry.min_severity]
			) {
				continue;
			}
		}

		const dedupeKey = `${entry.framework}:${entry.control_id}`;
		if (seen.has(dedupeKey)) continue;
		seen.add(dedupeKey);

		matched.push({
			framework: entry.framework,
			control_id: entry.control_id,
			title: entry.title,
			finding_categories: hitCategories,
			...(entry.rationale ? { rationale: entry.rationale } : {}),
			pack_id: entry.pack_id,
		});
	}

	return matched;
}

/** List registered packs (for docs / diagnostics). */
export function listPolicyPacks(): Array<{
	id: string;
	framework: PolicyPack["framework"];
	version: string;
	control_count: number;
}> {
	return POLICY_PACKS.map((pack) => ({
		id: pack.id,
		framework: pack.framework,
		version: pack.version,
		control_count: pack.controls.length,
	}));
}

/** SHIELD: list draft (not-yet-final) packs, excluded from live scoring. */
export function listDraftPolicyPacks(): Array<{
	id: string;
	framework: PolicyPack["framework"];
	version: string;
	control_count: number;
}> {
	return DRAFT_POLICY_PACKS.map((pack) => ({
		id: pack.id,
		framework: pack.framework,
		version: pack.version,
		control_count: pack.controls.length,
	}));
}
