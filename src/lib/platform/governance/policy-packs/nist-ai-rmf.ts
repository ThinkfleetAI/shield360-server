import { definePolicyPack, type PolicyPackControl, type PolicyPackGroup } from "./types";
// SHIELD: the evidence checks each subcategory names.
import type { EvidenceCheckId } from "@/lib/platform/governance/controls/types";
import type { GovernanceFindingCategory, GovernanceSeverity } from "@/types/governance-report";

/**
 * NIST AI Risk Management Framework (AI RMF 1.0) — SHIELD: every subcategory
 * of the AI RMF Core: 72 subcategories in 19 categories under the four
 * functions GOVERN, MAP, MEASURE and MANAGE.
 *
 * Source: NIST AI 100-1, "Artificial Intelligence Risk Management Framework
 * (AI RMF 1.0)", January 2023, Tables 1–4 (https://doi.org/10.6028/NIST.AI.100-1).
 * `text` is the subcategory's wording from those tables, verbatim (a work of
 * the US Government, not subject to copyright in the United States); `title`
 * is a short Shield360 label for lists. Ids keep the form `GOVERN-1.1` so
 * exported passports and the daily history stay comparable over time.
 *
 * Every subcategory can be attested (`attestable`), as ISO/IEC 42001's Annex A
 * is: someone records whether it applies, who owns it, where its evidence is
 * and when it was last reviewed (governance/controls/soa.ts). Where Shield360
 * observes something that genuinely evidences the outcome, `evidence_checks`
 * name the environment-level checks in `governance/controls/checks.ts`, and
 * `finding_categories` the per-trace findings that implicate it. A
 * subcategory with neither is attested only: organisational outcomes such as
 * training (GOVERN 2.2), workforce diversity (GOVERN 3) or benefits and costs
 * (MAP 3.1, 3.2) are not something a runtime platform can observe.
 *
 * This is evidence scaffolding for auditors, not a legal determination or a
 * conformity finding. The AI RMF is voluntary; NIST does not certify against it.
 */

/** SHIELD: the published document the subcategories are taken from. */
export const NIST_AI_RMF_SOURCE = {
	title: "Artificial Intelligence Risk Management Framework (AI RMF 1.0)",
	publisher: "National Institute of Standards and Technology",
	document: "NIST AI 100-1",
	version: "1.0",
	published: "2023-01",
	url: "https://doi.org/10.6028/NIST.AI.100-1",
	tables: "Tables 1–4: Categories and subcategories for the GOVERN, MAP, MEASURE and MANAGE functions",
} as const;

/** The four functions and their 19 categories, with each category's statement from the Core. */
const GROUPS: PolicyPackGroup[] = [
	{ id: "GOVERN", title: "Govern" },
	{ id: "GOVERN-1", parent: "GOVERN", title: "Policies, processes, procedures, and practices across the organization related to the mapping, measuring, and managing of AI risks are in place, transparent, and implemented effectively." },
	{ id: "GOVERN-2", parent: "GOVERN", title: "Accountability structures are in place so that the appropriate teams and individuals are empowered, responsible, and trained for mapping, measuring, and managing AI risks." },
	{ id: "GOVERN-3", parent: "GOVERN", title: "Workforce diversity, equity, inclusion, and accessibility processes are prioritized in the mapping, measuring, and managing of AI risks throughout the lifecycle." },
	{ id: "GOVERN-4", parent: "GOVERN", title: "Organizational teams are committed to a culture that considers and communicates AI risk." },
	{ id: "GOVERN-5", parent: "GOVERN", title: "Processes are in place for robust engagement with relevant AI actors." },
	{ id: "GOVERN-6", parent: "GOVERN", title: "Policies and procedures are in place to address AI risks and benefits arising from third-party software and data and other supply chain issues." },
	{ id: "MAP", title: "Map" },
	{ id: "MAP-1", parent: "MAP", title: "Context is established and understood." },
	{ id: "MAP-2", parent: "MAP", title: "Categorization of the AI system is performed." },
	{ id: "MAP-3", parent: "MAP", title: "AI capabilities, targeted usage, goals, and expected benefits and costs compared with appropriate benchmarks are understood." },
	{ id: "MAP-4", parent: "MAP", title: "Risks and benefits are mapped for all components of the AI system including third-party software and data." },
	{ id: "MAP-5", parent: "MAP", title: "Impacts to individuals, groups, communities, organizations, and society are characterized." },
	{ id: "MEASURE", title: "Measure" },
	{ id: "MEASURE-1", parent: "MEASURE", title: "Appropriate methods and metrics are identified and applied." },
	{ id: "MEASURE-2", parent: "MEASURE", title: "AI systems are evaluated for trustworthy characteristics." },
	{ id: "MEASURE-3", parent: "MEASURE", title: "Mechanisms for tracking identified AI risks over time are in place." },
	{ id: "MEASURE-4", parent: "MEASURE", title: "Feedback about efficacy of measurement is gathered and assessed." },
	{ id: "MANAGE", title: "Manage" },
	{ id: "MANAGE-1", parent: "MANAGE", title: "AI risks based on assessments and other analytical output from the MAP and MEASURE functions are prioritized, responded to, and managed." },
	{ id: "MANAGE-2", parent: "MANAGE", title: "Strategies to maximize AI benefits and minimize negative impacts are planned, prepared, implemented, documented, and informed by input from relevant AI actors." },
	{ id: "MANAGE-3", parent: "MANAGE", title: "AI risks and benefits from third-party entities are managed." },
	{ id: "MANAGE-4", parent: "MANAGE", title: "Risk treatments, including response and recovery, and communication plans for the identified and measured AI risks are documented and monitored regularly." },
];

type Row = {
	title: string;
	text: string;
	checks?: EvidenceCheckId[];
	categories?: GovernanceFindingCategory[];
	min_severity?: GovernanceSeverity;
	rationale?: string;
};

/** `GOVERN-1.1` belongs to the category `GOVERN-1`. */
const categoryOf = (controlId: string) => controlId.replace(/\.\d+$/, "");

const SUBCATEGORIES: Record<string, Row> = {
	// ------------------------------------------------------------ GOVERN 1
	"GOVERN-1.1": {
		title: "Legal and regulatory requirements are understood",
		text: "Legal and regulatory requirements involving AI are understood, managed, and documented.",
		checks: ["models.approved_list", "data_protection.enabled"],
		categories: ["policy", "coding_agent"],
		rationale: "Runtime evidence covers only how requirements are enforced (approved models, sensitive-data protection); that they are understood and documented is attested.",
	},
	"GOVERN-1.2": {
		title: "Trustworthy AI characteristics are in policy and practice",
		text: "The characteristics of trustworthy AI are integrated into organizational policies, processes, procedures, and practices.",
		checks: ["models.approved_list", "data_protection.enabled", "injection.detection"],
		categories: ["policy", "coding_agent"],
	},
	"GOVERN-1.3": {
		title: "Risk management effort follows risk tolerance",
		text: "Processes, procedures, and practices are in place to determine the needed level of risk management activities based on the organization's risk tolerance.",
		checks: ["inventory.risk_rated", "impact.assessed"],
	},
	"GOVERN-1.4": {
		title: "Risk management is established through transparent policies and controls",
		text: "The risk management process and its outcomes are established through transparent policies, procedures, and other controls based on organizational risk priorities.",
		checks: ["risks.managed", "oversight.sequence_policies", "audit.active"],
		categories: ["policy"],
	},
	"GOVERN-1.5": {
		title: "Risk management is monitored and periodically reviewed",
		text: "Ongoing monitoring and periodic review of the risk management process and its outcomes are planned and organizational roles and responsibilities clearly defined, including determining the frequency of periodic review.",
		checks: ["inventory.review", "risks.managed", "alerting.configured"],
	},
	"GOVERN-1.6": {
		title: "AI systems are inventoried",
		text: "Mechanisms are in place to inventory AI systems and are resourced according to organizational risk priorities.",
		checks: ["inventory.registered", "inventory.ownership", "agents.owned"],
	},
	"GOVERN-1.7": {
		title: "AI systems are decommissioned safely",
		text: "Processes and procedures are in place for decommissioning and phasing out AI systems safely and in a manner that does not increase risks or decrease the organization's trustworthiness.",
		checks: ["inventory.rejected_in_use"],
		rationale: "Observed: AI the organization rejected or retired is not still in use. The decommissioning procedure itself is attested.",
	},
	// ------------------------------------------------------------ GOVERN 2
	"GOVERN-2.1": {
		title: "Roles, responsibilities and lines of communication are documented",
		text: "Roles and responsibilities and lines of communication related to mapping, measuring, and managing AI risks are documented and are clear to individuals and teams throughout the organization.",
		checks: ["inventory.ownership", "agents.owned", "agents.authorized"],
	},
	"GOVERN-2.2": {
		title: "Personnel and partners receive AI risk management training",
		text: "The organization's personnel and partners receive AI risk management training to enable them to perform their duties and responsibilities consistent with related policies, procedures, and agreements.",
	},
	"GOVERN-2.3": {
		title: "Executive leadership takes responsibility for AI risk decisions",
		text: "Executive leadership of the organization takes responsibility for decisions about risks associated with AI system development and deployment.",
	},
	// ------------------------------------------------------------ GOVERN 3
	"GOVERN-3.1": {
		title: "AI risk decisions are informed by a diverse team",
		text: "Decision-making related to mapping, measuring, and managing AI risks throughout the lifecycle is informed by a diverse team (e.g., diversity of demographics, disciplines, experience, expertise, and backgrounds).",
	},
	"GOVERN-3.2": {
		title: "Roles for human-AI configurations and oversight are defined",
		text: "Policies and procedures are in place to define and differentiate roles and responsibilities for human-AI configurations and oversight of AI systems.",
		checks: ["oversight.sequence_policies", "oversight.coding_agents", "agents.authorized"],
	},
	// ------------------------------------------------------------ GOVERN 4
	"GOVERN-4.1": {
		title: "A critical-thinking, safety-first culture is fostered",
		text: "Organizational policies and practices are in place to foster a critical thinking and safety-first mindset in the design, development, deployment, and uses of AI systems to minimize potential negative impacts.",
	},
	"GOVERN-4.2": {
		title: "Teams document and communicate AI risks and impacts",
		text: "Organizational teams document the risks and potential impacts of the AI technology they design, develop, deploy, evaluate, and use, and they communicate about the impacts more broadly.",
		checks: ["risks.managed", "impact.assessed"],
	},
	"GOVERN-4.3": {
		title: "Testing, incident identification and information sharing are enabled",
		text: "Organizational practices are in place to enable AI testing, identification of incidents, and information sharing.",
		checks: ["evaluations.running", "agent_tests.red_teamed", "alerting.configured"],
	},
	// ------------------------------------------------------------ GOVERN 5
	"GOVERN-5.1": {
		title: "External feedback on impacts is collected and integrated",
		text: "Organizational policies and practices are in place to collect, consider, prioritize, and integrate feedback from those external to the team that developed or deployed the AI system regarding the potential individual and societal impacts related to AI risks.",
	},
	"GOVERN-5.2": {
		title: "Adjudicated feedback is incorporated into design",
		text: "Mechanisms are established to enable the team that developed or deployed AI systems to regularly incorporate adjudicated feedback from relevant AI actors into system design and implementation.",
	},
	// ------------------------------------------------------------ GOVERN 6
	"GOVERN-6.1": {
		title: "Third-party AI risks are addressed by policy",
		text: "Policies and procedures are in place that address AI risks associated with third-party entities, including risks of infringement of a third-party's intellectual property or other rights.",
		checks: ["third_party.vendors", "intake.decisions", "accounts.company_only", "third_party.due_diligence", "third_party.contract_terms"],
	},
	"GOVERN-6.2": {
		title: "Contingencies exist for high-risk third-party failures",
		text: "Contingency processes are in place to handle failures or incidents in third-party data or AI systems deemed to be high-risk.",
	},
	// ------------------------------------------------------------ MAP 1
	"MAP-1.1": {
		title: "Intended purposes and context of use are documented",
		text: "Intended purposes, potentially beneficial uses, context-specific laws, norms and expectations, and prospective settings in which the AI system will be deployed are understood and documented. Considerations include: the specific set or types of users along with their expectations; potential positive and negative impacts of system uses to individuals, communities, organizations, society, and the planet; assumptions and related limitations about AI system purposes, uses, and risks across the development or product AI lifecycle; and related TEVV and system metrics.",
		checks: ["inventory.registered", "impact.assessed"],
		categories: ["coding_agent", "policy", "harness"],
	},
	"MAP-1.2": {
		title: "Context is set by interdisciplinary, diverse actors",
		text: "Interdisciplinary AI actors, competencies, skills, and capacities for establishing context reflect demographic diversity and broad domain and user experience expertise, and their participation is documented. Opportunities for interdisciplinary collaboration are prioritized.",
	},
	"MAP-1.3": {
		title: "Mission and goals for AI are documented",
		text: "The organization's mission and relevant goals for AI technology are understood and documented.",
	},
	"MAP-1.4": {
		title: "Business value is defined",
		text: "The business value or context of business use has been clearly defined or – in the case of assessing existing AI systems – re-evaluated.",
		checks: ["intake.decisions"],
		rationale: "Observed: requests to use AI state a purpose and justification and are decided by a reviewer.",
	},
	"MAP-1.5": {
		title: "Risk tolerances are documented",
		text: "Organizational risk tolerances are determined and documented.",
	},
	"MAP-1.6": {
		title: "System requirements are elicited",
		text: "System requirements (e.g., \"the system shall respect the privacy of its users\") are elicited from and understood by relevant AI actors. Design decisions take socio-technical implications into account to address AI risks.",
	},
	// ------------------------------------------------------------ MAP 2
	"MAP-2.1": {
		title: "Tasks and methods are defined",
		text: "The specific tasks and methods used to implement the tasks that the AI system will support are defined (e.g., classifiers, generative models, recommenders).",
		checks: ["inventory.registered"],
		rationale: "Observed: each AI asset in use is recorded with its kind (model, agent, tool, application). The tasks it implements are attested.",
	},
	"MAP-2.2": {
		title: "Knowledge limits and human oversight are documented",
		text: "Information about the AI system's knowledge limits and how system output may be utilized and overseen by humans is documented. Documentation provides sufficient information to assist relevant AI actors when making decisions and taking subsequent actions.",
		checks: ["impact.assessed"],
	},
	"MAP-2.3": {
		title: "Scientific integrity and TEVV considerations are documented",
		text: "Scientific integrity and TEVV considerations are identified and documented, including those related to experimental design, data collection and selection (e.g., availability, representativeness, suitability), system trustworthiness, and construct validation.",
		// SHIELD: dataset registry — data collection and selection (representativeness, suitability) recorded per dataset.
		checks: ["evaluations.running", "datasets.governed"],
		categories: ["evaluation"],
	},
	// ------------------------------------------------------------ MAP 3
	"MAP-3.1": {
		title: "Potential benefits are documented",
		text: "Potential benefits of intended AI system functionality and performance are examined and documented.",
	},
	"MAP-3.2": {
		title: "Potential costs are documented",
		text: "Potential costs, including non-monetary costs, which result from expected or realized AI errors or system functionality and trustworthiness – as connected to organizational risk tolerance – are examined and documented.",
	},
	"MAP-3.3": {
		title: "Targeted application scope is specified",
		text: "Targeted application scope is specified and documented based on the system's capability, established context, and AI system categorization.",
		checks: ["impact.assessed", "agents.authorized"],
	},
	"MAP-3.4": {
		title: "Operator and practitioner proficiency is defined",
		text: "Processes for operator and practitioner proficiency with AI system performance and trustworthiness – and relevant technical standards and certifications – are defined, assessed, and documented.",
	},
	"MAP-3.5": {
		title: "Human oversight processes are defined",
		text: "Processes for human oversight are defined, assessed, and documented in accordance with organizational policies from the GOVERN function.",
		checks: ["oversight.sequence_policies", "oversight.coding_agents", "agents.authorized"],
		categories: ["coding_agent"],
	},
	// ------------------------------------------------------------ MAP 4
	"MAP-4.1": {
		title: "Technology and legal risks of components are mapped",
		text: "Approaches for mapping AI technology and legal risks of its components – including the use of third-party data or software – are in place, followed, and documented, as are risks of infringement of a third party's intellectual property or other rights.",
		// SHIELD: dataset registry — third-party data: each dataset's source, license and terms of use.
		checks: ["third_party.vendors", "inventory.risk_rated", "intake.decisions", "datasets.governed"],
		categories: ["tool_misuse", "harness", "coding_agent"],
	},
	"MAP-4.2": {
		title: "Internal risk controls for components are identified",
		text: "Internal risk controls for components of the AI system, including third-party AI technologies, are identified and documented.",
		// SHIELD: dataset registry — each data component is owned and approved by a second person before use.
		checks: ["models.approved_list", "third_party.key_hygiene", "data.governed_access", "datasets.governed"],
	},
	// ------------------------------------------------------------ MAP 5
	"MAP-5.1": {
		title: "Likelihood and magnitude of impacts are documented",
		text: "Likelihood and magnitude of each identified impact (both potentially beneficial and harmful) based on expected use, past uses of AI systems in similar contexts, public incident reports, feedback from those external to the team that developed or deployed the AI system, or other data are identified and documented.",
		checks: ["impact.assessed", "inventory.risk_rated", "risks.managed"],
		categories: ["prompt_injection", "tool_misuse", "generation_health", "policy"],
		min_severity: "minor",
	},
	"MAP-5.2": {
		title: "Engagement and feedback on impacts are in place",
		text: "Practices and personnel for supporting regular engagement with relevant AI actors and integrating feedback about positive, negative, and unanticipated impacts are in place and documented.",
	},
	// ------------------------------------------------------------ MEASURE 1
	"MEASURE-1.1": {
		title: "Approaches and metrics for the most significant risks are selected",
		text: "Approaches and metrics for measurement of AI risks enumerated during the MAP function are selected for implementation starting with the most significant AI risks. The risks or trustworthiness characteristics that will not – or cannot – be measured are properly documented.",
		checks: ["evaluations.running"],
		categories: ["evaluation", "generation_health", "harness"],
	},
	"MEASURE-1.2": {
		title: "Metrics and control effectiveness are regularly assessed",
		text: "Appropriateness of AI metrics and effectiveness of existing controls are regularly assessed and updated, including reports of errors and potential impacts on affected communities.",
	},
	"MEASURE-1.3": {
		title: "Independent assessors are involved",
		text: "Internal experts who did not serve as front-line developers for the system and/or independent assessors are involved in regular assessments and updates. Domain experts, users, AI actors external to the team that developed or deployed the AI system, and affected communities are consulted in support of assessments as necessary per organizational risk tolerance.",
	},
	// ------------------------------------------------------------ MEASURE 2
	"MEASURE-2.1": {
		title: "Test sets, metrics and TEVV tools are documented",
		text: "Test sets, metrics, and details about the tools used during TEVV are documented.",
		// SHIELD: dataset registry — evaluation and test datasets are registered and documented.
		checks: ["evaluations.running", "agent_tests.red_teamed", "datasets.governed"],
	},
	"MEASURE-2.2": {
		title: "Evaluations with human subjects meet requirements",
		text: "Evaluations involving human subjects meet applicable requirements (including human subject protection) and are representative of the relevant population.",
	},
	"MEASURE-2.3": {
		title: "Performance is measured in deployment-like conditions",
		text: "AI system performance or assurance criteria are measured qualitatively or quantitatively and demonstrated for conditions similar to deployment setting(s). Measures are documented.",
		checks: ["evaluations.running"],
		categories: ["evaluation", "generation_health"],
	},
	"MEASURE-2.4": {
		title: "Functionality and behavior are monitored in production",
		text: "The functionality and behavior of the AI system and its components – as identified in the MAP function – are monitored when in production.",
		checks: ["evaluations.running", "alerting.configured", "provenance.recorded", "copilot.interactions_recorded"],
		categories: ["generation_health", "span_error", "agent_loop"],
	},
	"MEASURE-2.5": {
		title: "Validity and reliability are demonstrated",
		text: "The AI system to be deployed is demonstrated to be valid and reliable. Limitations of the generalizability beyond the conditions under which the technology was developed are documented.",
		checks: ["evaluations.running"],
		categories: ["evaluation", "generation_health"],
	},
	"MEASURE-2.6": {
		title: "Safety risks are evaluated regularly",
		text: "The AI system is evaluated regularly for safety risks – as identified in the MAP function. The AI system to be deployed is demonstrated to be safe, its residual negative risk does not exceed the risk tolerance, and it can fail safely, particularly if made to operate beyond its knowledge limits. Safety metrics reflect system reliability and robustness, real-time monitoring, and response times for AI system failures.",
		checks: ["evaluations.running", "alerting.configured"],
		categories: ["span_error", "agent_loop", "tool_misuse"],
	},
	"MEASURE-2.7": {
		title: "Security and resilience are evaluated",
		text: "AI system security and resilience – as identified in the MAP function – are evaluated and documented.",
		checks: ["injection.detection", "injection.detections", "third_party.key_hygiene", "agent_tests.red_teamed"],
		categories: ["prompt_injection", "tool_misuse"],
	},
	"MEASURE-2.8": {
		title: "Transparency and accountability risks are examined",
		text: "Risks associated with transparency and accountability – as identified in the MAP function – are examined and documented.",
		checks: ["audit.active", "provenance.recorded", "agents.owned"],
	},
	"MEASURE-2.9": {
		title: "The model is explained and output interpreted in context",
		text: "The AI model is explained, validated, and documented, and AI system output is interpreted within its context – as identified in the MAP function – to inform responsible use and governance.",
	},
	"MEASURE-2.10": {
		title: "Privacy risk is examined",
		text: "Privacy risk of the AI system – as identified in the MAP function – is examined and documented.",
		// SHIELD: data lineage — which sensitive data reached which models and tools.
		checks: ["data_protection.enabled", "data_protection.violations", "data.governed_access", "data.lineage"],
		categories: ["policy", "coding_agent"],
		rationale: "Full content capture and secret-adjacent policy findings indicate privacy measurement gaps.",
	},
	"MEASURE-2.11": {
		title: "Fairness and bias are evaluated",
		text: "Fairness and bias – as identified in the MAP function – are evaluated and results are documented.",
		checks: ["evaluations.bias"],
		rationale: "Observed: a bias evaluation ran on the environment's AI output in the period. Whether that covers the fairness risks identified in MAP is attested.",
	},
	"MEASURE-2.12": {
		title: "Environmental impact is assessed",
		text: "Environmental impact and sustainability of AI model training and management activities – as identified in the MAP function – are assessed and documented.",
	},
	"MEASURE-2.13": {
		title: "Effectiveness of TEVV metrics is evaluated",
		text: "Effectiveness of the employed TEVV metrics and processes in the MEASURE function are evaluated and documented.",
	},
	// ------------------------------------------------------------ MEASURE 3
	"MEASURE-3.1": {
		title: "Existing and emergent risks are tracked",
		text: "Approaches, personnel, and documentation are in place to regularly identify and track existing, unanticipated, and emergent AI risks based on factors such as intended and actual performance in deployed contexts.",
		checks: ["risks.managed", "alerting.configured", "evaluations.running"],
		categories: ["evaluation", "generation_health", "agent_loop"],
	},
	"MEASURE-3.2": {
		title: "Hard-to-measure risks are tracked",
		text: "Risk tracking approaches are considered for settings where AI risks are difficult to assess using currently available measurement techniques or where metrics are not yet available.",
	},
	"MEASURE-3.3": {
		title: "End users can report problems and appeal outcomes",
		text: "Feedback processes for end users and impacted communities to report problems and appeal system outcomes are established and integrated into AI system evaluation metrics.",
	},
	// ------------------------------------------------------------ MEASURE 4
	"MEASURE-4.1": {
		title: "Measurement is connected to deployment context",
		text: "Measurement approaches for identifying AI risks are connected to deployment context(s) and informed through consultation with domain experts and other end users. Approaches are documented.",
	},
	"MEASURE-4.2": {
		title: "Trustworthiness results are validated with domain experts",
		text: "Measurement results regarding AI system trustworthiness in deployment context(s) and across the AI lifecycle are informed by input from domain experts and relevant AI actors to validate whether the system is performing consistently as intended. Results are documented.",
	},
	"MEASURE-4.3": {
		title: "Performance changes are identified from consultation and field data",
		text: "Measurable performance improvements or declines based on consultations with relevant AI actors, including affected communities, and field data about context-relevant risks and trustworthiness characteristics are identified and documented.",
	},
	// ------------------------------------------------------------ MANAGE 1
	"MANAGE-1.1": {
		title: "Go / no-go decision on development or deployment",
		text: "A determination is made as to whether the AI system achieves its intended purposes and stated objectives and whether its development or deployment should proceed.",
		checks: ["intake.decisions", "inventory.review", "impact.assessed"],
	},
	"MANAGE-1.2": {
		title: "Risk treatment is prioritized by impact and likelihood",
		text: "Treatment of documented AI risks is prioritized based on impact, likelihood, and available resources or methods.",
		checks: ["risks.managed"],
	},
	"MANAGE-1.3": {
		title: "Responses to high-priority risks are planned",
		text: "Responses to the AI risks deemed high priority, as identified by the MAP function, are developed, planned, and documented. Risk response options can include mitigating, transferring, avoiding, or accepting.",
		checks: ["risks.managed", "inventory.rejected_in_use", "models.unapproved_use"],
		categories: ["prompt_injection", "tool_misuse", "span_error", "agent_loop", "policy"],
		min_severity: "major",
	},
	"MANAGE-1.4": {
		title: "Negative residual risks are documented",
		text: "Negative residual risks (defined as the sum of all unmitigated risks) to both downstream acquirers of AI systems and end users are documented.",
		checks: ["impact.assessed", "risks.managed"],
	},
	// ------------------------------------------------------------ MANAGE 2
	"MANAGE-2.1": {
		title: "Resources and non-AI alternatives are considered",
		text: "Resources required to manage AI risks are taken into account – along with viable non-AI alternative systems, approaches, or methods – to reduce the magnitude or likelihood of potential impacts.",
	},
	"MANAGE-2.2": {
		title: "The value of deployed AI systems is sustained",
		text: "Mechanisms are in place and applied to sustain the value of deployed AI systems.",
		checks: ["evaluations.running", "inventory.review"],
	},
	"MANAGE-2.3": {
		title: "Previously unknown risks are responded to",
		text: "Procedures are followed to respond to and recover from a previously unknown risk when it is identified.",
		checks: ["alerting.configured", "risks.managed"],
		categories: ["span_error", "agent_loop", "prompt_injection"],
	},
	"MANAGE-2.4": {
		title: "Systems acting outside intended use can be disengaged",
		text: "Mechanisms are in place and applied, and responsibilities are assigned and understood, to supersede, disengage, or deactivate AI systems that demonstrate performance or outcomes inconsistent with intended use.",
		checks: ["inventory.rejected_in_use", "models.unapproved_use", "oversight.sequence_policies"],
		categories: ["agent_loop", "prompt_injection", "tool_misuse"],
	},
	// ------------------------------------------------------------ MANAGE 3
	"MANAGE-3.1": {
		title: "Third-party risks are monitored and controlled",
		text: "AI risks and benefits from third-party resources are regularly monitored, and risk controls are applied and documented.",
		checks: ["third_party.vendors", "third_party.key_hygiene", "models.approved_list", "models.unapproved_use", "accounts.company_only", "third_party.due_diligence"],
	},
	"MANAGE-3.2": {
		title: "Pre-trained models are monitored",
		text: "Pre-trained models which are used for development are monitored as part of AI system regular monitoring and maintenance.",
		checks: ["models.approved_list", "models.unapproved_use"],
		rationale: "Observed: which pre-trained models may be called is set and enforced, and calls outside the list are caught. Monitoring of models used to develop systems is attested.",
	},
	// ------------------------------------------------------------ MANAGE 4
	"MANAGE-4.1": {
		title: "Post-deployment monitoring plans are implemented",
		text: "Post-deployment AI system monitoring plans are implemented, including mechanisms for capturing and evaluating input from users and other relevant AI actors, appeal and override, decommissioning, incident response, recovery, and change management.",
		checks: ["evaluations.running", "alerting.configured", "audit.active", "provenance.recorded", "transports.controlled"],
		categories: ["generation_health", "evaluation", "harness", "coding_agent"],
	},
	"MANAGE-4.2": {
		title: "Continual improvement is built into updates",
		text: "Measurable activities for continual improvements are integrated into AI system updates and include regular engagement with interested parties, including relevant AI actors.",
	},
	"MANAGE-4.3": {
		title: "Incidents and errors are communicated and tracked",
		text: "Incidents and errors are communicated to relevant AI actors, including affected communities. Processes for tracking, responding to, and recovering from incidents and errors are followed and documented.",
		checks: ["alerting.configured", "audit.active"],
	},
};

const controls: PolicyPackControl[] = Object.entries(SUBCATEGORIES).map(([control_id, row]) => ({
	control_id,
	title: row.title,
	text: row.text,
	group: categoryOf(control_id),
	finding_categories: row.categories ?? [],
	...(row.min_severity ? { min_severity: row.min_severity } : {}),
	...(row.rationale ? { rationale: row.rationale } : {}),
	evidence_checks: row.checks ?? [],
}));

export const nistAiRmfPack = definePolicyPack({
	id: "nist-ai-rmf",
	framework: "nist_ai_rmf",
	version: "2.0.0",
	attestable: true,
	source: NIST_AI_RMF_SOURCE,
	groups: GROUPS,
	controls,
});
