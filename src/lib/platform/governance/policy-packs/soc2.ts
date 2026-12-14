import { definePolicyPack } from "./types";

/**
 * SHIELD: developer standards — SOC 2 (AICPA Trust Services Criteria, 2017,
 * points of focus revised 2022): the common criteria a secure-development
 * and change-management review leans on. Criterion ids are the published
 * ones; titles are short paraphrases, not the criteria's wording, which is
 * the AICPA's. Which criteria a check supports is Shield360's reading of the
 * points of focus; an auditor may map them differently.
 *
 * Evidence scaffolding for the auditor's testing, not an opinion on the
 * design or operating effectiveness of a control.
 */
export const soc2SecureDevelopmentPack = definePolicyPack({
	id: "soc2-secure-development",
	framework: "soc2",
	version: "1.0.0",
	controls: [
		{
			control_id: "CC5.3",
			title: "Control activities are deployed through policies and procedures",
			finding_categories: [],
			evidence_checks: ["data_protection.enabled", "models.approved_list", "oversight.sequence_policies"],
			rationale: "The policy for AI-assisted development is configured and enforced, not only written down.",
		},
		{
			control_id: "CC6.8",
			title: "Unauthorized or malicious software is prevented or detected",
			finding_categories: [],
			evidence_checks: ["repo.dependency_alerts", "repo.code_scanning", "models.unapproved_use", "inventory.rejected_in_use"],
			rationale: "Vulnerable dependencies and code are detected, and unapproved AI tools and models are stopped.",
		},
		{
			control_id: "CC7.1",
			title: "Configuration changes and newly discovered vulnerabilities are detected and monitored",
			finding_categories: [],
			evidence_checks: ["repo.dependency_alerts", "repo.code_scanning", "repo.secret_scanning"],
			rationale: "Every connected repository is watched for new vulnerabilities and leaked secrets.",
		},
		{
			control_id: "CC7.2",
			title: "System components are monitored for anomalies",
			finding_categories: [],
			evidence_checks: ["oversight.coding_agents", "injection.detections", "alerting.configured", "audit.active"],
			rationale: "Coding agents' sessions are monitored, injection attempts are handled, and anomalies reach a person.",
		},
		{
			control_id: "CC8.1",
			title: "Changes are authorized, tested, approved and implemented",
			finding_categories: [],
			evidence_checks: ["repo.branch_protection", "repo.required_reviews", "repo.codeowners", "provenance.recorded"],
			rationale:
				"Changes reach the default branch only through an approved pull request with owners, and changes written by AI agents carry their provenance.",
		},
		{
			control_id: "CC9.2",
			title: "Risks from vendors and business partners are assessed and managed",
			finding_categories: [],
			evidence_checks: ["third_party.vendors", "models.approved_list", "third_party.due_diligence", "third_party.contract_terms"],
			rationale: "AI vendors whose tools write code have an owner and an approval decision; vendors have current due diligence and contracts with audit and cooperation terms.",
		},
	],
});
