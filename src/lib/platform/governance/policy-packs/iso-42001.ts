import { definePolicyPack } from "./types";

/**
 * SHIELD: ISO/IEC 42001:2023 (AI management systems) — all 38 Annex A
 * reference controls, so the Statement of Applicability is complete.
 *
 * Control ids follow Annex A's numbering. Titles are concise paraphrases of
 * the published control titles, not the standard's exact wording; check them
 * against your copy of the standard before quoting them.
 *
 * Every control can be attested (`attestable`): someone records whether it
 * applies, who owns it, where its evidence is and when it was last reviewed
 * (governance/controls/soa.ts). Where runtime evidence also speaks to a
 * control, `evidence_checks` name the environment-level checks in
 * `governance/controls/checks.ts`; a control with none is attested only.
 *
 * This is evidence scaffolding for auditors, not a legal determination or a
 * certification finding.
 */
export const iso42001Pack = definePolicyPack({
	id: "iso-42001",
	framework: "iso_42001",
	version: "1.4.0",
	attestable: true,
	controls: [
		{
			control_id: "A.2.2",
			title: "AI policy",
			finding_categories: ["policy"],
			evidence_checks: ["models.approved_list", "data_protection.enabled", "oversight.sequence_policies"],
			rationale: "Runtime evidence that the organization's AI policy is configured and enforced, not only written down.",
		},
		{
			control_id: "A.2.3",
			title: "Alignment of the AI policy with other policies",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.2.4",
			title: "Periodic review of the AI policy",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.3.2",
			title: "AI roles and responsibilities",
			finding_categories: [],
			evidence_checks: ["inventory.ownership", "agents.authorized", "agents.owned"],
		},
		{
			control_id: "A.3.3",
			title: "Reporting of concerns",
			finding_categories: [],
			evidence_checks: ["alerting.configured"],
		},
		{
			control_id: "A.4.2",
			title: "Resource documentation",
			finding_categories: [],
			evidence_checks: ["inventory.registered", "inventory.review"],
		},
		{
			control_id: "A.4.3",
			title: "Data resources documented",
			finding_categories: [],
			evidence_checks: ["data_protection.enabled", "data_protection.violations"],
		},
		{
			control_id: "A.4.4",
			title: "Tooling resources",
			finding_categories: ["harness"],
			// SHIELD: code security — the AI components shield360 scan lists in apps' code are tooling resources.
			evidence_checks: ["inventory.registered", "models.approved_list", "inventory.rejected_in_use", "code.ai_bom"],
		},
		{
			control_id: "A.4.5",
			title: "System and computing resources documented",
			finding_categories: [],
			evidence_checks: ["inventory.registered"],
		},
		{
			control_id: "A.4.6",
			title: "People and competencies documented",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.5.2",
			title: "AI system impact assessment process",
			finding_categories: [],
			evidence_checks: ["impact.assessed", "inventory.risk_rated", "inventory.review"],
		},
		{
			control_id: "A.5.3",
			title: "Impact assessments recorded",
			finding_categories: [],
			evidence_checks: ["impact.assessed", "inventory.risk_rated"],
		},
		{
			control_id: "A.5.4",
			title: "Assessing AI system impact on individuals or groups",
			finding_categories: ["evaluation"],
			evidence_checks: ["impact.assessed", "evaluations.running", "inventory.risk_rated"],
		},
		{
			control_id: "A.5.5",
			title: "Societal impact assessment",
			finding_categories: [],
			// SHIELD: an assessment records the societal impact of each in-scope system.
			evidence_checks: ["impact.assessed"],
		},
		{
			control_id: "A.6.1.2",
			title: "Objectives for responsible AI development",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.6.1.3",
			title: "Responsible design and development processes",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.6.2.2",
			title: "AI system requirements",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.6.2.3",
			title: "Design and development records",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.6.2.4",
			title: "AI system verification and validation",
			finding_categories: ["evaluation", "generation_health"],
			// SHIELD: agent tests red teaming — adversarial verification of each system under test before and after change.
			// SHIELD: code security — known vulnerabilities and committed secrets in the code are triaged.
			evidence_checks: ["evaluations.running", "agent_tests.red_teamed", "code.findings_triaged"],
		},
		{
			control_id: "A.6.2.5",
			title: "Deployment planning",
			finding_categories: [],
			evidence_checks: ["models.approved_list", "models.unapproved_use", "intake.decisions", "transports.controlled"],
		},
		{
			control_id: "A.6.2.6",
			title: "AI system operation and monitoring",
			finding_categories: ["span_error", "generation_health", "agent_loop", "prompt_injection"],
			evidence_checks: ["alerting.configured", "injection.detection", "evaluations.running"],
		},
		{
			control_id: "A.6.2.7",
			title: "Technical documentation",
			finding_categories: [],
			evidence_checks: ["audit.active", "provenance.recorded"],
		},
		{
			control_id: "A.6.2.8",
			title: "AI system recording of event logs",
			finding_categories: ["harness", "coding_agent"],
			evidence_checks: ["audit.active", "retention.configured", "copilot.interactions_recorded"],
		},
		{
			control_id: "A.7.2",
			title: "Data for development and enhancement of AI systems",
			finding_categories: ["policy"],
			evidence_checks: ["data_protection.enabled", "data_protection.violations", "data.governed_access", "data.lineage", "datasets.governed"],
			rationale: "What data reaches AI systems at runtime: sensitive-data protection and what it caught. SHIELD: and the datasets that train, evaluate or ground them, registered with owner, provenance, license and classification.",
		},
		{
			control_id: "A.7.3",
			title: "Acquiring data",
			finding_categories: [],
			// SHIELD: dataset registry — each dataset's source, collection method, collection period, license and legal basis.
			evidence_checks: ["datasets.governed"],
		},
		{
			control_id: "A.7.4",
			title: "Data quality",
			finding_categories: [],
			// SHIELD: dataset registry — each dataset's quality and bias examination.
			evidence_checks: ["datasets.governed"],
		},
		{
			control_id: "A.7.5",
			title: "Data provenance",
			finding_categories: [],
			evidence_checks: ["provenance.recorded", "data.governed_access", "data.lineage", "datasets.governed"],
		},
		{
			control_id: "A.7.6",
			title: "Preparing data",
			finding_categories: [],
			// SHIELD: dataset registry — each dataset's recorded preparation (labeling, cleaning, enrichment) is part of its examination.
			evidence_checks: ["datasets.governed"],
		},
		{
			control_id: "A.8.2",
			title: "System documentation and information for users",
			finding_categories: [],
			evidence_checks: ["inventory.registered"],
		},
		{
			control_id: "A.8.3",
			title: "Reporting by external parties",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.8.4",
			title: "Communication of incidents",
			finding_categories: ["prompt_injection"],
			evidence_checks: ["alerting.configured", "injection.detections"],
		},
		{
			control_id: "A.8.5",
			title: "Information for interested parties",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.9.2",
			title: "Processes for responsible use of AI systems",
			finding_categories: ["policy", "coding_agent"],
			evidence_checks: ["models.approved_list", "data_protection.enabled", "oversight.coding_agents", "intake.decisions", "accounts.company_only", "agents.authorized"],
		},
		{
			control_id: "A.9.3",
			title: "Objectives for responsible use",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "A.9.4",
			title: "Intended use of the AI system",
			finding_categories: ["policy", "tool_misuse"],
			evidence_checks: ["models.unapproved_use", "inventory.rejected_in_use", "intake.decisions"],
		},
		{
			control_id: "A.10.2",
			title: "Allocating responsibilities",
			finding_categories: [],
			evidence_checks: ["third_party.vendors"],
		},
		{
			control_id: "A.10.3",
			title: "Suppliers",
			finding_categories: [],
			evidence_checks: ["third_party.vendors", "third_party.key_hygiene", "intake.decisions", "accounts.company_only", "third_party.due_diligence", "third_party.contract_terms"],
		},
		{
			control_id: "A.10.4",
			title: "Customer relationships",
			finding_categories: [],
			evidence_checks: [],
		},
	],
});
