import { definePolicyPack } from "./types";

/**
 * SHIELD: US federal AI and cybersecurity requirements an agency (or a
 * contractor operating a system for one) must show evidence for, mapped to
 * what Shield360 observes. Read from the documents themselves on 2026-11-09:
 *
 *   OMB M-25-21  Accelerating Federal Use of AI through Innovation, Governance,
 *                and Public Trust (2025-04-03; replaces M-24-10). §3(b)(v) use
 *                case inventories; §4(a) high-impact determinations; §4(b)(i)–(vii)
 *                minimum risk management practices for high-impact AI.
 *   OMB M-25-22  Driving Efficient Acquisition of Artificial Intelligence in
 *                Government (2025-04-03). §3(e) IP rights and use of government
 *                data; §4(c)(ii) vendor lock-in; §4(e) contract administration.
 *   OMB M-26-04  Increasing Public Trust in Artificial Intelligence Through
 *                Unbiased AI Principles (2025-12-11; implements EO 14319; sunsets
 *                two years after issuance). §1, Appendix A.
 *   OMB M-26-14  Ensuring Effective and Efficient Agency Logging and Network
 *                Visibility to Defend Against Evolving Cyber Threats (2026-05-22;
 *                rescinds M-21-31). Appendix B minimum logging baseline.
 *   CISA BOD 26-04  Prioritizing Security Updates Based on Risk (2026-06-10;
 *                supersedes and revokes BOD 22-01 and BOD 19-02).
 *
 * Wording quoted in `text` is from these documents (works of the US
 * Government). Ids keep the document and section ("M-25-21 4(b)(iii)").
 * Requirements a runtime platform cannot observe (training, appeals, public
 * feedback, independent review) are attested only. This is evidence
 * scaffolding for an agency's own assessment, not an authorization to
 * operate, a FedRAMP authorization, or a legal determination.
 */

export const US_FEDERAL_AI_SOURCES = [
	{ title: "Accelerating Federal Use of AI through Innovation, Governance, and Public Trust", publisher: "Office of Management and Budget", document: "M-25-21", version: "2025-04-03", published: "2025-04", url: "https://www.whitehouse.gov/wp-content/uploads/2025/02/M-25-21-Accelerating-Federal-Use-of-AI-through-Innovation-Governance-and-Public-Trust.pdf" },
	{ title: "Driving Efficient Acquisition of Artificial Intelligence in Government", publisher: "Office of Management and Budget", document: "M-25-22", version: "2025-04-03", published: "2025-04", url: "https://www.whitehouse.gov/wp-content/uploads/2025/02/M-25-22-Driving-Efficient-Acquisition-of-Artificial-Intelligence-in-Government.pdf" },
	{ title: "Increasing Public Trust in Artificial Intelligence Through Unbiased AI Principles", publisher: "Office of Management and Budget", document: "M-26-04", version: "2025-12-11", published: "2025-12", url: "https://www.whitehouse.gov/wp-content/uploads/2025/12/M-26-04-Increasing-Public-Trust-in-Artificial-Intelligence-Through-Unbiased-AI-Principles-1.pdf" },
	{ title: "Ensuring Effective and Efficient Agency Logging and Network Visibility to Defend Against Evolving Cyber Threats", publisher: "Office of Management and Budget", document: "M-26-14", version: "2026-05-22", published: "2026-05", url: "https://www.whitehouse.gov/wp-content/uploads/2026/05/M-26-14-Ensuring-Effective-and-Efficient-Agency-Logging-and-Network-Visibility-to-Defend-Against-Evolving-Cyber-Threats.pdf" },
	{ title: "Prioritizing Security Updates Based on Risk", publisher: "Cybersecurity and Infrastructure Security Agency", document: "BOD 26-04", version: "2026-06-10", published: "2026-06", url: "https://www.cisa.gov/news-events/directives/bod-26-04-prioritizing-security-updates-based-risk" },
] as const;

export const usFederalAiPack = definePolicyPack({
	id: "us-federal-ai",
	framework: "us_federal_ai",
	version: "1.0.0",
	attestable: true,
	groups: [
		{ id: "M-25-21", title: "OMB M-25-21: AI governance and minimum risk management practices" },
		{ id: "M-25-22", title: "OMB M-25-22: Acquisition of AI" },
		{ id: "M-26-04", title: "OMB M-26-04: Unbiased AI Principles in LLM procurement" },
		{ id: "M-26-14", title: "OMB M-26-14: Logging and network visibility" },
		{ id: "BOD-26-04", title: "CISA BOD 26-04: Security updates by risk" },
	],
	controls: [
		// ── M-25-21 ──────────────────────────────────────────────────────────
		{
			control_id: "M-25-21 3(b)(v)",
			group: "M-25-21",
			title: "Keep the AI use case inventory current",
			finding_categories: [],
			evidence_checks: ["inventory.registered", "inventory.ownership", "inventory.review"],
			rationale: "Every AI system, model and agent Shield360 sees is in the inventory with an owner and a review date; the inventory export is the starting point for the agency's annual submission.",
		},
		{
			control_id: "M-25-21 4(a)",
			group: "M-25-21",
			title: "Determine and document high-impact AI",
			finding_categories: [],
			evidence_checks: ["inventory.risk_rated", "impact.assessed"],
			rationale: "Each inventoried use case carries a risk rating and, where rated high, an impact assessment. The high-impact determination itself is the CAIO's; Shield360 records it.",
		},
		{
			control_id: "M-25-21 4(b)(i)",
			group: "M-25-21",
			title: "Conduct pre-deployment testing",
			text: "Agencies must develop pre-deployment testing and prepare risk mitigation plans that reflect expected real-world outcomes and identify expected benefits to the AI use.",
			finding_categories: [],
			evidence_checks: ["agent_tests.red_teamed", "evaluations.running"],
			rationale: "Agent tests and evaluations run against the AI before release. Where source, models or data are not available, the memo allows querying the service and observing outputs, which is what these tests do.",
		},
		{
			control_id: "M-25-21 4(b)(ii)",
			group: "M-25-21",
			title: "Complete an AI impact assessment",
			text: "Agencies must complete an AI impact assessment before deploying any high-impact AI use case.",
			finding_categories: [],
			evidence_checks: ["impact.assessed"],
			rationale: "Impact assessments are recorded per use case with their review schedule. Elements F (independent review) and G (signed risk acceptance) are attested by the agency.",
		},
		{
			control_id: "M-25-21 4(b)(iii)",
			group: "M-25-21",
			title: "Conduct ongoing monitoring for performance and potential adverse impacts",
			text: "Ongoing monitoring must be designed to detect unforeseen circumstances, changes to an AI system after deployment, or changes to the context of use or associated data.",
			finding_categories: ["prompt_injection", "tool_misuse", "evaluation", "policy"],
			min_severity: "major",
			evidence_checks: ["evaluations.running", "alerting.configured", "injection.detection", "data_protection.enabled", "audit.active"],
			rationale: "Live evaluations, alerts, prompt-injection and sensitive-data detection, and the audit trail. Agent Blueprints and pinned MCP services detect changes to an AI system after deployment.",
		},
		{
			control_id: "M-25-21 4(b)(iv)",
			group: "M-25-21",
			title: "Ensure adequate human training and assessment",
			finding_categories: [],
			rationale: "Attested: operator training is organizational and not observable at run time.",
		},
		{
			control_id: "M-25-21 4(b)(v)",
			group: "M-25-21",
			title: "Provide additional human oversight, intervention, and accountability",
			text: "When practicable and consistent with existing agency practices, agencies must ensure that the AI functionality has an appropriate fail-safe that minimizes the risk of significant harm.",
			finding_categories: [],
			evidence_checks: ["agents.authorized", "agents.owned", "oversight.sequence_policies"],
			rationale: "Every agent has an accountable owner and an authorization profile; approvals and action policies keep a human in the loop; the kill switch (with its signed record and automatic stop) is the fail-safe.",
		},
		{
			control_id: "M-25-21 4(b)(vi)",
			group: "M-25-21",
			title: "Offer consistent remedies or appeals",
			finding_categories: [],
			rationale: "Attested: the agency's human review and appeals process for people affected by AI-enabled decisions.",
		},
		{
			control_id: "M-25-21 4(b)(vii)",
			group: "M-25-21",
			title: "Consult and incorporate feedback from end users and the public",
			finding_categories: [],
			rationale: "Attested: the agency's feedback channel for each use case.",
		},
		// ── M-25-22 ──────────────────────────────────────────────────────────
		{
			control_id: "M-25-22 3(e)(iii)",
			group: "M-25-22",
			title: "Limit the vendor's collection and retention of agency data",
			text: "such information must only be collected and retained by a vendor when reasonably necessary to serve the intended purposes of the contract",
			finding_categories: ["policy"],
			evidence_checks: ["data_protection.enabled", "retention.configured"],
			rationale: "Sensitive data is masked or blocked before it reaches an AI vendor, and retention is set. Shield360 itself stores nothing sensitive unless the organization opts in.",
		},
		{
			control_id: "M-25-22 3(e)(iv)",
			group: "M-25-22",
			title: "Prohibit training on agency data without consent",
			text: "Ensuring contracts permanently prohibit the use of non-public inputted agency data and outputted results to further train publicly or commercially available AI algorithms",
			finding_categories: [],
			evidence_checks: ["third_party.contract_terms", "accounts.company_only"],
			rationale: "Vendor records carry the no-training term; staff use company accounts, not personal ones whose terms allow training.",
		},
		{
			control_id: "M-25-22 4(c)(ii)",
			group: "M-25-22",
			title: "Protect against vendor lock-in",
			finding_categories: [],
			evidence_checks: ["third_party.contract_terms"],
			rationale: "Portability and licensing terms are recorded per vendor. Shield360 exports every record it holds in open formats.",
		},
		{
			control_id: "M-25-22 4(e)(ii)",
			group: "M-25-22",
			title: "Perform contractual oversight of AI systems",
			text: "This includes monitoring system performance to ensure that any emerging risks to privacy, civil rights, and civil liberties are identified and mitigated as appropriate.",
			finding_categories: ["evaluation", "policy"],
			evidence_checks: ["third_party.vendors", "third_party.due_diligence", "evaluations.running"],
			rationale: "Each AI vendor is recorded with due diligence, and the vendor's AI is monitored in use.",
		},
		{
			control_id: "M-25-22 4(e)(iv)",
			group: "M-25-22",
			title: "Set sunset criteria",
			finding_categories: [],
			rationale: "Attested: criteria for retiring an AI system. Cost and performance trends in Shield360 inform them.",
		},
		// ── M-26-04 ──────────────────────────────────────────────────────────
		{
			control_id: "M-26-04 1(a)",
			group: "M-26-04",
			title: "Require the Unbiased AI Principles in LLM contracts",
			text: "Agencies must ensure that any solicitation or order for procurement of an LLM they issue after the date of this memorandum includes contractual requirements addressing compliance with the Unbiased AI Principles",
			finding_categories: [],
			evidence_checks: ["third_party.contract_terms", "models.approved_list"],
			rationale: "Vendor records carry the contract terms, and only approved models are used.",
		},
		{
			control_id: "M-26-04 1(c)",
			group: "M-26-04",
			title: "Let LLM users report outputs that violate the principles",
			text: "Updated policies must include processes for agency users of LLMs to report outputs that violate the Unbiased AI Principles.",
			finding_categories: [],
			rationale: "Attested: the reporting process. Reports can be filed as Shield360 cases.",
		},
		{
			control_id: "M-26-04 App. A(1)(A)",
			group: "M-26-04",
			title: "Obtain the minimum LLM transparency documentation",
			finding_categories: [],
			evidence_checks: ["third_party.due_diligence"],
			rationale: "Acceptable use policy, model, system or data cards, end-user resources and a feedback mechanism, kept as vendor due diligence.",
		},
		// ── M-26-14 ──────────────────────────────────────────────────────────
		{
			control_id: "M-26-14 B.1",
			group: "M-26-14",
			title: "Keep logs searchable for 6 months and retrievable for a year",
			text: "Retained logs must be actively searchable for a minimum of 6 months after creation to support continuous event monitoring (CEM). They must be retrievable for a year after creation to support threat-hunting, investigation, response, and forensics (THIRF).",
			finding_categories: [],
			evidence_checks: ["logs.retained_six_months", "retention.configured"],
			rationale: "Shield360's retention keeps AI, agent and security events searchable for at least six months; set the year of retrievable storage in the retention settings or the SIEM it streams to.",
		},
		{
			control_id: "M-26-14 B.2",
			group: "M-26-14",
			title: "Make logs available to the agency's top-level SOC",
			finding_categories: [],
			evidence_checks: ["audit.active", "alerting.configured"],
			rationale: "Events and alerts stream to the agency's SIEM through the SIEM integrations, so the SOC sees them with the rest of its logs.",
		},
		{
			control_id: "M-26-14 B.5",
			group: "M-26-14",
			title: "Collect the minimum log content for CEM and THIRF",
			finding_categories: ["prompt_injection", "tool_misuse"],
			evidence_checks: ["audit.active", "agents.authorized", "injection.detections", "alerting.configured"],
			rationale:
				"For AI and agents: the identity used (the agent and the person it acts for, through hand-offs), source and destination, data accessed, privilege changes (grants, elevations, kill switch), suspicious and anomalous activity, and automated alerts for them.",
		},
		// ── BOD 26-04 ────────────────────────────────────────────────────────
		{
			control_id: "BOD 26-04",
			group: "BOD-26-04",
			title: "Remediate vulnerabilities by risk, within the directive's timelines",
			finding_categories: [],
			evidence_checks: ["code.ai_bom", "code.findings_triaged"],
			rationale: "Vulnerabilities in AI packages, models and code are found and triaged. The remediation deadlines are the directive's Table 1, applied by the agency's vulnerability management.",
		},
	],
});
