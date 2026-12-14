import { definePolicyPack, type PolicyPackGroup } from "./types";

/** SHIELD: the published text the Articles are taken from. */
export const EU_AI_ACT_PACK_SOURCE = {
	title: "Regulation (EU) 2024/1689 laying down harmonised rules on artificial intelligence (Artificial Intelligence Act)",
	publisher: "Official Journal of the European Union",
	document: "OJ L, 2024/1689",
	version: "12.7.2024",
	published: "2024-07",
	url: "https://eur-lex.europa.eu/eli/reg/2024/1689/oj",
	tables: "Chapters I–V and IX: the Articles that place obligations on providers, deployers, importers, distributors and general-purpose AI model providers",
} as const;

/** The chapters the Articles sit in, in the Regulation's order. */
const GROUPS: PolicyPackGroup[] = [
	{ id: "Chapter-I", title: "General provisions" },
	{ id: "Chapter-II", title: "Prohibited AI practices" },
	{ id: "Chapter-III", title: "High-risk AI systems" },
	{ id: "Chapter-IV", title: "Transparency obligations for providers and deployers of certain AI systems" },
	{ id: "Chapter-V", title: "General-purpose AI models" },
	{ id: "Chapter-IX", title: "Post-market monitoring, information sharing and market surveillance" },
];

/**
 * SHIELD: EU AI Act — Regulation (EU) 2024/1689, every Article that places an
 * obligation on an organisation that builds or uses AI: providers, deployers,
 * importers, distributors and providers of general-purpose AI models.
 *
 * Source: the Regulation as published in the Official Journal (OJ L,
 * 2024/1689, 12.7.2024; ELI http://data.europa.eu/eli/reg/2024/1689/oj,
 * https://eur-lex.europa.eu/eli/reg/2024/1689/oj). Article numbers and titles
 * are the Regulation's own; they were checked against that text on
 * 2026-10-14. Articles addressed only to authorities, notified bodies, the
 * Commission or the AI Office (Chapters VI–VIII, X–XIII, and Art. 7, 8,
 * 28–42, 44–46, 51–52, 56–71, 74–85, 87–113) are left out: they place no
 * obligation an organisation can evidence. Art. 60–61 (testing in real world
 * conditions) are left out too: they apply only to a provider that tests
 * outside a sandbox, and are evidenced with that test plan.
 *
 * Every Article can be attested (`attestable`): whether it applies, who owns
 * it, where its evidence is and when it was last reviewed. Which Articles
 * apply is also derived from the organisation's roles and each AI system's
 * classification (governance/eu-ai-act/applicability.ts): an Article nobody
 * decided on that cannot apply is shown as not applicable with the reason.
 * Where Shield360 observes something that speaks to an Article,
 * `evidence_checks` name the checks; an Article with none is attested only.
 *
 * Evidence scaffolding, not legal advice, a legal determination or a
 * conformity assessment.
 */
export const euAiActPack = definePolicyPack({
	id: "eu-ai-act",
	framework: "eu_ai_act",
	version: "2.0.0",
	attestable: true,
	source: EU_AI_ACT_PACK_SOURCE,
	groups: GROUPS,
	controls: [
		// Chapter I — General provisions
		{
			control_id: "Art.4",
			group: "Chapter-I",
			title: "AI literacy",
			finding_categories: [],
			evidence_checks: ["eu.literacy"],
		},
		// Chapter II — Prohibited AI practices
		{
			control_id: "Art.5",
			group: "Chapter-II",
			title: "Prohibited AI practices",
			finding_categories: [],
			evidence_checks: ["eu.prohibited_screening", "inventory.rejected_in_use", "intake.decisions"],
			rationale: "Every AI request is screened against Art. 5(1)(a)–(h), and no system classified as prohibited is in use.",
		},
		// Chapter III, Section 1 — Classification of AI systems as high-risk
		{
			control_id: "Art.6",
			group: "Chapter-III",
			title: "Classification rules for high-risk AI systems",
			finding_categories: [],
			evidence_checks: ["eu.classified", "inventory.registered"],
			rationale: "Each AI system in use is classified, and an Annex III system treated as not high-risk has its Art. 6(3) assessment documented (Art. 6(4)).",
		},
		// Chapter III, Section 2 — Requirements for high-risk AI systems
		{
			control_id: "Art.9",
			group: "Chapter-III",
			title: "Risk management system",
			finding_categories: ["prompt_injection", "tool_misuse", "agent_loop", "span_error", "policy"],
			evidence_checks: ["inventory.risk_rated", "impact.assessed", "injection.detection", "alerting.configured"],
		},
		{
			control_id: "Art.10",
			group: "Chapter-III",
			title: "Data and data governance",
			finding_categories: ["policy", "coding_agent", "evaluation"],
			evidence_checks: ["data_protection.enabled", "data_protection.violations", "data.governed_access", "data.lineage", "datasets.governed"],
			rationale: "Content-capture and classification findings speak to how training/ops data is handled at runtime. SHIELD: the dataset registry records, for each training, validation and testing dataset, the Art. 10(2) governance practices and the Art. 10(3) quality examination.",
		},
		{
			control_id: "Art.11",
			group: "Chapter-III",
			title: "Technical documentation",
			finding_categories: [],
			evidence_checks: ["eu.tech_docs"],
			rationale: "Each high-risk system the organization provides has the Annex IV documentation, observed or referenced.",
		},
		{
			control_id: "Art.12",
			group: "Chapter-III",
			title: "Record-keeping",
			finding_categories: ["coding_agent", "harness", "policy"],
			evidence_checks: ["audit.active", "retention.configured", "provenance.recorded"],
		},
		{
			control_id: "Art.13",
			group: "Chapter-III",
			title: "Transparency and provision of information to deployers",
			finding_categories: ["coding_agent", "policy", "generation_health"],
			evidence_checks: ["inventory.registered"],
		},
		{
			control_id: "Art.14",
			group: "Chapter-III",
			title: "Human oversight",
			finding_categories: ["tool_misuse", "agent_loop", "policy", "coding_agent"],
			evidence_checks: ["oversight.sequence_policies", "oversight.coding_agents", "agents.authorized"],
			rationale: "Autonomous tool loops and elevated permission modes implicate oversight effectiveness.",
		},
		{
			control_id: "Art.15",
			group: "Chapter-III",
			title: "Accuracy, robustness and cybersecurity",
			finding_categories: ["prompt_injection", "tool_misuse", "generation_health", "evaluation", "span_error"],
			evidence_checks: ["evaluations.running", "injection.detection", "injection.detections", "third_party.key_hygiene", "agent_tests.red_teamed"],
		},
		// Chapter III, Section 3 — Obligations of providers and deployers of high-risk AI systems and other parties
		{
			control_id: "Art.16",
			group: "Chapter-III",
			title: "Obligations of providers of high-risk AI systems",
			finding_categories: [],
			evidence_checks: ["eu.tech_docs", "logs.retained_six_months", "eu.registration"],
		},
		{
			control_id: "Art.17",
			group: "Chapter-III",
			title: "Quality management system",
			finding_categories: [],
			evidence_checks: ["transports.controlled"],
			rationale: "Changes to AI artifacts released through approved transports evidence the procedures for modifications (Art. 17(1)(a)); the rest of the system is attested.",
		},
		{
			control_id: "Art.18",
			group: "Chapter-III",
			title: "Documentation keeping",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.19",
			group: "Chapter-III",
			title: "Automatically generated logs",
			finding_categories: [],
			evidence_checks: ["logs.retained_six_months", "audit.active"],
		},
		{
			control_id: "Art.20",
			group: "Chapter-III",
			title: "Corrective actions and duty of information",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.21",
			group: "Chapter-III",
			title: "Cooperation with competent authorities",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.22",
			group: "Chapter-III",
			title: "Authorised representatives of providers of high-risk AI systems",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.23",
			group: "Chapter-III",
			title: "Obligations of importers",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.24",
			group: "Chapter-III",
			title: "Obligations of distributors",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.25",
			group: "Chapter-III",
			title: "Responsibilities along the AI value chain",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.26",
			group: "Chapter-III",
			title: "Obligations of deployers of high-risk AI systems",
			finding_categories: ["coding_agent", "harness", "policy", "evaluation", "generation_health"],
			min_severity: "minor",
			evidence_checks: ["inventory.ownership", "models.approved_list", "models.unapproved_use", "audit.active", "agents.authorized", "agents.owned", "logs.retained_six_months", "eu.incidents"],
		},
		{
			control_id: "Art.27",
			group: "Chapter-III",
			title: "Fundamental rights impact assessment for high-risk AI systems",
			finding_categories: [],
			evidence_checks: ["eu.fria"],
		},
		// Chapter III, Section 5 — Standards, conformity assessment, certificates, registration
		{
			control_id: "Art.43",
			group: "Chapter-III",
			title: "Conformity assessment",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.47",
			group: "Chapter-III",
			title: "EU declaration of conformity",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.48",
			group: "Chapter-III",
			title: "CE marking",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.49",
			group: "Chapter-III",
			title: "Registration",
			finding_categories: [],
			evidence_checks: ["eu.registration"],
		},
		// Chapter IV — Transparency obligations for providers and deployers of certain AI systems
		{
			control_id: "Art.50",
			group: "Chapter-IV",
			title: "Transparency obligations for providers and deployers of certain AI systems",
			finding_categories: [],
			evidence_checks: ["eu.transparency"],
		},
		// Chapter V — General-purpose AI models
		{
			control_id: "Art.53",
			group: "Chapter-V",
			title: "Obligations for providers of general-purpose AI models",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.54",
			group: "Chapter-V",
			title: "Authorised representatives of providers of general-purpose AI models",
			finding_categories: [],
			evidence_checks: [],
		},
		{
			control_id: "Art.55",
			group: "Chapter-V",
			title: "Obligations of providers of general-purpose AI models with systemic risk",
			finding_categories: [],
			evidence_checks: [],
		},
		// Chapter IX — Post-market monitoring, information sharing and market surveillance
		{
			control_id: "Art.72",
			group: "Chapter-IX",
			title: "Post-market monitoring by providers and post-market monitoring plan for high-risk AI systems",
			finding_categories: ["generation_health", "evaluation", "agent_loop", "span_error"],
			evidence_checks: ["evaluations.running", "alerting.configured", "eu.incidents"],
		},
		{
			control_id: "Art.73",
			group: "Chapter-IX",
			title: "Reporting of serious incidents",
			finding_categories: [],
			evidence_checks: ["eu.incidents", "alerting.configured"],
			rationale: "Serious incidents are recorded with the deadline of Art. 73(2)–(4) and reported in time.",
		},
		{
			control_id: "Art.86",
			group: "Chapter-IX",
			title: "Right to explanation of individual decision-making",
			finding_categories: [],
			evidence_checks: [],
		},
	],
});
