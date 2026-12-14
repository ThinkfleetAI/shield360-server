import { definePolicyPack } from "./types";

/**
 * SHIELD: developer standards — ISO/IEC 27001:2022 Annex A, the
 * technological controls on development and change (A.8.4, A.8.8,
 * A.8.25–A.8.32). Ids follow Annex A's numbering; titles are concise
 * paraphrases, so check them against your copy of the standard before
 * quoting them.
 *
 * A.8.27 (secure architecture and engineering principles), A.8.31
 * (separation of environments) and A.8.33 (test information) are left out:
 * nothing Shield360 observes shows them yet. A.8.30 treats an AI coding agent
 * as outsourced development; that reading is Shield360's, not the
 * standard's. Evidence scaffolding for an auditor, not a certification
 * finding.
 */
export const iso27001SecureDevelopmentPack = definePolicyPack({
	id: "iso-27001-secure-development",
	framework: "iso_27001",
	version: "1.0.0",
	controls: [
		{
			control_id: "A.8.4",
			title: "Access to source code",
			finding_categories: [],
			evidence_checks: ["repo.branch_protection", "repo.codeowners"],
		},
		{
			control_id: "A.8.8",
			title: "Management of technical vulnerabilities",
			finding_categories: [],
			evidence_checks: ["repo.dependency_alerts", "repo.code_scanning", "repo.secret_scanning"],
		},
		{
			control_id: "A.8.25",
			title: "Secure development life cycle",
			finding_categories: [],
			evidence_checks: ["repo.branch_protection", "repo.required_reviews", "oversight.coding_agents"],
		},
		{
			control_id: "A.8.26",
			title: "Application security requirements",
			finding_categories: [],
			evidence_checks: ["data_protection.enabled", "models.approved_list"],
			rationale: "Covers the requirements for AI-assisted development; the written requirements arrive with the standards library.",
		},
		{
			control_id: "A.8.28",
			title: "Secure coding",
			finding_categories: [],
			evidence_checks: ["oversight.coding_agents", "data_protection.violations", "repo.secret_scanning", "repo.code_scanning"],
			rationale: "Secure coding is enforced where AI writes code and checked where it lands.",
		},
		{
			control_id: "A.8.29",
			title: "Security testing in development and acceptance",
			finding_categories: [],
			evidence_checks: ["repo.code_scanning"],
		},
		{
			control_id: "A.8.30",
			title: "Outsourced development",
			finding_categories: [],
			evidence_checks: ["oversight.coding_agents", "provenance.recorded", "third_party.vendors"],
			rationale: "Treats AI coding agents as outsourced developers: supervised, attributed, and from approved vendors.",
		},
		{
			control_id: "A.8.32",
			title: "Change management",
			finding_categories: [],
			evidence_checks: ["repo.branch_protection", "repo.required_reviews", "provenance.recorded"],
		},
	],
});
