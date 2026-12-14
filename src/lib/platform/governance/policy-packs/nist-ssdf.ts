import { definePolicyPack } from "./types";

/**
 * SHIELD: developer standards — NIST SP 800-218, Secure Software Development
 * Framework (SSDF) version 1.1: the practices that what Shield360 observes can
 * speak to. Practice ids and names follow the publication (a US government
 * work). Tasks within a practice (PO.1.1, PW.7.2…) are listed in the
 * rationale where a check answers only some of them.
 *
 * Not every practice is here. Left out until there is honest evidence for
 * them: PO.1/PW.1 as written requirements (the standards library, phase 2),
 * PS.2 and PS.3 (release integrity and archiving), PW.2 (design review), PW.6
 * (build configuration), PW.8 (testing executable code), PW.9 (secure
 * defaults), RV.2 and RV.3 (remediation and root cause). A control's status
 * is evidence scaffolding for an assessor, not an attestation of conformance.
 */
export const nistSsdfPack = definePolicyPack({
	id: "nist-ssdf",
	framework: "nist_ssdf",
	version: "1.0.0",
	controls: [
		{
			control_id: "PO.1",
			title: "Define security requirements for software development",
			finding_categories: [],
			evidence_checks: ["data_protection.enabled", "oversight.sequence_policies", "models.approved_list"],
			rationale:
				"Today this shows the requirements for AI-assisted development are configured and enforced (sensitive data, agent action sequences, approved models). The written secure coding standard itself arrives with the standards library.",
		},
		{
			control_id: "PO.2",
			title: "Implement roles and responsibilities",
			finding_categories: [],
			evidence_checks: ["repo.codeowners", "inventory.ownership"],
			rationale: "Code has named owners in every connected repository, and AI tools in use have an accountable owner.",
		},
		{
			control_id: "PO.3",
			title: "Implement supporting toolchains",
			finding_categories: [],
			evidence_checks: ["repo.code_scanning", "repo.secret_scanning", "repo.dependency_alerts", "oversight.coding_agents"],
			rationale: "The security toolchain is switched on and reporting (PO.3.2), and coding agents run under Shield360's hooks.",
		},
		{
			control_id: "PO.4",
			title: "Define and use criteria for software security checks",
			finding_categories: [],
			evidence_checks: ["repo.branch_protection", "repo.required_reviews"],
			rationale: "The default branch only takes a change through the gate the team defined: protection, required reviews and (counted) required status checks.",
		},
		{
			control_id: "PO.5",
			title: "Implement and maintain secure environments for software development",
			finding_categories: [],
			evidence_checks: ["third_party.key_hygiene", "data_protection.enabled", "audit.active"],
			rationale: "Covers the AI part of the development environment: provider keys, data leaving through coding agents, and an audit trail.",
		},
		{
			control_id: "PS.1",
			title: "Protect all forms of code from unauthorized access and tampering",
			finding_categories: [],
			evidence_checks: ["repo.branch_protection", "repo.required_reviews", "provenance.recorded"],
			rationale: "Changes reach the default branch only through review, and AI agents' changes are recorded with whose authority they acted under.",
		},
		{
			control_id: "PW.4",
			title: "Reuse existing, well-secured software when feasible instead of duplicating functionality",
			finding_categories: [],
			evidence_checks: ["repo.dependency_alerts", "models.approved_list", "third_party.vendors"],
			rationale: "Third-party components are monitored for known vulnerabilities (PW.4.4), and third-party AI models and vendors are approved before use.",
		},
		{
			control_id: "PW.5",
			title: "Create source code by adhering to secure coding practices",
			finding_categories: [],
			evidence_checks: ["oversight.coding_agents", "data_protection.violations", "injection.detection"],
			rationale: "Enforced where AI writes the code: coding agents run under the guard, and secrets or personal data caught in their sessions were stopped.",
		},
		{
			control_id: "PW.7",
			title: "Review and/or analyze human-readable code to identify vulnerabilities and verify compliance with security requirements",
			finding_categories: [],
			evidence_checks: ["repo.required_reviews", "repo.codeowners", "repo.code_scanning"],
			rationale: "Peer review is required (PW.7.1) and code is analyzed by a scanner whose results reach GitHub (PW.7.2).",
		},
		{
			control_id: "RV.1",
			title: "Identify and confirm vulnerabilities on an ongoing basis",
			finding_categories: [],
			evidence_checks: ["repo.dependency_alerts", "repo.code_scanning", "repo.secret_scanning", "alerting.configured"],
			rationale: "Vulnerability and secret detection runs continuously on every connected repository, and governance alerts reach a person.",
		},
	],
});
