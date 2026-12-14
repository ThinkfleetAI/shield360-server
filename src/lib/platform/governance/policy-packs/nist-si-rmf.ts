import { definePolicyPack, type PolicyPackControl, type PolicyPackGroup } from "./types";
// SHIELD: the evidence checks each subcategory names.
import type { EvidenceCheckId } from "@/lib/platform/governance/controls/types";
import type { GovernanceFindingCategory, GovernanceSeverity } from "@/types/governance-report";

/**
 * NIST Super Intelligence Risk Management Framework (SI RMF 2.0) — SHIELD:
 * every subcategory of the SI RMF Core: 72 subcategories in 19 categories under
 * the four functions GOVERN, MAP, MEASURE and MANAGE.
 *
 * ⚠️ DRAFT. This pack maps the **Initial Public Draft** of SI RMF 2.0
 * (NIST SP 2400-101 ipd, 9 Dec 2026), which is open for public comment through
 * 8 Feb 2027. It is NOT final. The pack is registered as a draft
 * (`draft: true`) and is kept OUT of the active `POLICY_PACKS` registry so it
 * does NOT affect live scoring, Statements of Applicability or evidence
 * packages. It exists so the mapping is ready to flip live the day SP 2400-101
 * is finalized — at which point move it into `POLICY_PACKS` and confirm the
 * subcategory wording against the final publication. Until then, nothing here
 * is a conformance claim.
 *
 * Source: NIST SP 2400-101 ipd, "Super Intelligence Risk Management Framework
 * (SI RMF 2.0): Initial Public Draft", December 2026, Tables 2–5. SI RMF 2.0 is
 * the successor to the AI RMF 1.0 (NIST AI 100-1, Jan 2023); per Executive
 * Order 14434 (29 Sep 2026) NIST uses "super intelligence" (SI) in place of
 * "artificial intelligence". The draft keeps the AI RMF 1.0 structure and is
 * backward-compatible with its crosswalks, so the subcategory ids here map 1:1
 * to the ids in `nist-ai-rmf.ts` and reuse the same evidence-check and
 * finding-category wiring; only the titles and wording are the 2.0 text.
 *
 * `text` is the subcategory's wording from Tables 2–5, verbatim (a work of the
 * US Government, not subject to copyright in the United States); `title` is the
 * subcategory's own short name from the draft. Ids keep the form `GOVERN-1.1`
 * so exported passports and the daily history stay comparable with 1.0.
 *
 * What is new in 2.0 that this pack reflects (see the crosswalk doc): named
 * subcategory titles; an 8th trustworthy characteristic, "Accurate with
 * Systematic Error Managed" (MEASURE-2.11); explicit SI-inventory
 * (GOVERN-1.6), decommissioning (GOVERN-1.7, MANAGE-2.4) and incident-response
 * (GOVERN-4.3, MANAGE-4.3) subcategories; and an agentic emphasis in the
 * "Secure and Resilient" characteristic (scope constraints, least-privilege,
 * traceable logging), which Shield360's agent controls evidence directly.
 *
 * This is evidence scaffolding for auditors, not a legal determination or a
 * conformity finding. The SI RMF is voluntary; NIST does not certify against it.
 */

/** SHIELD: the published draft the subcategories are taken from. */
export const NIST_SI_RMF_SOURCE = {
	title: "Super Intelligence Risk Management Framework (SI RMF 2.0): Initial Public Draft",
	publisher: "National Institute of Standards and Technology",
	document: "NIST SP 2400-101 ipd",
	version: "2.0 (initial public draft)",
	published: "2026-12",
	url: "https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.2400-101.ipd.pdf",
	tables: "Tables 2–5: Categories and subcategories for the GOVERN, MAP, MEASURE and MANAGE functions",
} as const;

/** The four functions and their 19 categories, with each category's statement from the Core. */
const GROUPS: PolicyPackGroup[] = [
	{ id: "GOVERN", title: "Govern" },
	{ id: "GOVERN-1", parent: "GOVERN", title: "Establishing SI policies and processes: Organizational policies and procedures related to the mapping, measuring, and managing of SI risks are established or updated, transparent, and implemented." },
	{ id: "GOVERN-2", parent: "GOVERN", title: "Defining roles and responsibilities: Accountability structures ensure personnel are empowered, responsible, and trained to map, measure, and manage SI risks." },
	{ id: "GOVERN-3", parent: "GOVERN", title: "Building an SI risk management workforce: Cross-functional expertise, accessibility requirements, and broad SI actor input are integrated in the mapping, measuring, and managing of SI risks." },
	{ id: "GOVERN-4", parent: "GOVERN", title: "Promoting a risk-aware culture: Policies, procedures, and methods are established, updated, and sustained as part of organizational SI risk management practices." },
	{ id: "GOVERN-5", parent: "GOVERN", title: "Establishing stakeholder engagement processes: Processes are in place for engagement with relevant SI actors throughout the SI lifecycle." },
	{ id: "GOVERN-6", parent: "GOVERN", title: "Establishing third-party risk management for the SI system: Policies and procedures are in place to address SI risks related to third-party products (algorithms and data) and other supply chain vulnerabilities." },
	{ id: "MAP", title: "Map" },
	{ id: "MAP-1", parent: "MAP", title: "Understanding the operating context: The SI system's deployment context is understood or re-evaluated, defined, and documented." },
	{ id: "MAP-2", parent: "MAP", title: "Understanding the SI system: Categorization of the SI system's tasks, technical methodologies, and oversight requirements is performed and documented." },
	{ id: "MAP-3", parent: "MAP", title: "Understanding costs, benefits, and readiness: SI capabilities, targeted usage, and goals are benchmarked against expected benefits and potential costs (monetary and non-monetary)." },
	{ id: "MAP-4", parent: "MAP", title: "Understanding SI system components: Component-level impacts of the SI system, including third-party software and data, are incorporated into the SI system view." },
	{ id: "MAP-5", parent: "MAP", title: "Understanding SI system impacts: SI risk assessments to evaluate the likelihood and severity of potential impacts are conducted and recorded." },
	{ id: "MEASURE", title: "Measure" },
	{ id: "MEASURE-1", parent: "MEASURE", title: "Methods and metrics: Appropriate methods and metrics for measuring SI-related risks are identified, documented, prioritized, and applied to the SI system." },
	{ id: "MEASURE-2", parent: "MEASURE", title: "Evaluating SI systems: SI systems are evaluated for trustworthiness characteristics based on organizational risk tolerance." },
	{ id: "MEASURE-3", parent: "MEASURE", title: "Tracking risks: Risk tracking mechanisms are established." },
	{ id: "MEASURE-4", parent: "MEASURE", title: "Gathering feedback on SI measurement: Measurement efficacy is assessed, validated, and documented against real-world performance in accordance with organizational risk tolerance." },
	{ id: "MANAGE", title: "Manage" },
	{ id: "MANAGE-1", parent: "MANAGE", title: "Prioritizing and responding to SI risk: The SI risks identified in the MAP function and analyzed in the MEASURE function are prioritized, treated, and managed to ensure the SI system meets its objectives." },
	{ id: "MANAGE-2", parent: "MANAGE", title: "Maximizing benefits: Methods to maximize SI benefits and constrain negative impacts in accordance with organizational risk tolerance are planned, prepared, implemented, and documented." },
	{ id: "MANAGE-3", parent: "MANAGE", title: "Managing third-party risk: SI benefits and risks from third-party entities are managed." },
	{ id: "MANAGE-4", parent: "MANAGE", title: "Ongoing risk management: Risk response, recovery, and communication plans are documented, regularly monitored, and executed upon the realization of SI risks." },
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
		title: "Legal and regulatory",
		text: "Applicable legal and regulatory requirements are understood, documented, and considered as part of organizational SI risk management.",
		checks: ["models.approved_list", "data_protection.enabled"],
		categories: ["policy", "coding_agent"],
		rationale: "Runtime evidence covers only how requirements are enforced (approved models, sensitive-data protection); that they are understood and documented is attested.",
	},
	"GOVERN-1.2": {
		title: "Defining trustworthy SI policies",
		text: "Organizational polices are developed using the SI trustworthiness characteristics (see Section 3).",
		checks: ["models.approved_list", "data_protection.enabled", "injection.detection"],
		categories: ["policy", "coding_agent"],
	},
	"GOVERN-1.3": {
		title: "Establishing risk management processes",
		text: "Specific processes are established to determine the scale of risk management activities needed based on organizational risk tolerance (see Section 1.2).",
		checks: ["inventory.risk_rated", "impact.assessed"],
	},
	"GOVERN-1.4": {
		title: "Establishing transparency and documentation processes",
		text: "Documentation processes and controls are implemented to ensure SI risk management is sufficiently transparent in accordance with organizational risk priorities (see Section 1.3).",
		checks: ["risks.managed", "oversight.sequence_policies", "audit.active"],
		categories: ["policy"],
	},
	"GOVERN-1.5": {
		title: "Establishing monitoring and review processes",
		text: "Roles are defined and processes are in place for the continuous monitoring and periodic review of SI risk outcomes (see Section 1.4).",
		checks: ["inventory.review", "risks.managed", "alerting.configured"],
	},
	"GOVERN-1.6": {
		title: "Building the SI inventory",
		text: "An inventory of SI systems is maintained, and resources are allocated according to organizational risk priorities (see Section 1.3).",
		checks: ["inventory.registered", "inventory.ownership", "agents.owned"],
	},
	"GOVERN-1.7": {
		title: "Establishing decommissioning processes",
		text: "Processes and procedures are in place to retire or take SI systems offline without exceeding organizational risk tolerance (see Section 1.2).",
		checks: ["inventory.rejected_in_use"],
		rationale: "Observed: SI the organization rejected or retired is not still in use. The decommissioning procedure itself is attested.",
	},
	// ------------------------------------------------------------ GOVERN 2
	"GOVERN-2.1": {
		title: "Establishing roles and responsibilities",
		text: "Defined roles, responsibilities, and communication channels for SI risk management are established or updated and disseminated across the organization (see Section 3.4).",
		checks: ["inventory.ownership", "agents.owned", "agents.authorized"],
	},
	"GOVERN-2.2": {
		title: "Training for SI risk management",
		text: "Procedures are in place for personnel and external partners to receive organization-defined SI risk training that aligns their duties with organizational SI risk management priorities (see Section 1.3).",
	},
	"GOVERN-2.3": {
		title: "Accountability of executive leadership",
		text: "Procedures enable executive leadership to provide oversight and accountability for high-level decisions regarding SI system risks.",
	},
	// ------------------------------------------------------------ GOVERN 3
	"GOVERN-3.1": {
		title: "Leveraging organizational perspectives",
		text: "Risk-related decision making is informed by a team possessing an end-to-end SI lifecycle view, applicable skills, and technical expertise (see Section 2 and Table 1).",
	},
	"GOVERN-3.2": {
		title: "Defining human-SI configuration",
		text: "Policies define and differentiate roles and responsibilities for human-SI configurations and the oversight of SI systems.",
		checks: ["oversight.sequence_policies", "oversight.coding_agents", "agents.authorized"],
	},
	// ------------------------------------------------------------ GOVERN 4
	"GOVERN-4.1": {
		title: "Establishing a risk-aware culture",
		text: "Critical thinking and a risk-aware mindset are fostered by policies and procedures throughout the SI lifecycle (see Section 1.4).",
	},
	"GOVERN-4.2": {
		title: "Documenting impact",
		text: "Methods are in place to track the risks and potential impacts of SI technology (see Section 3.4) to inform SI risk assessments (see MAP 5).",
		checks: ["risks.managed", "impact.assessed"],
	},
	"GOVERN-4.3": {
		title: "Establishing SI incident response and information-sharing processes",
		text: "Monitoring systems, methods, and communication protocols are established to identify and classify impacts, and report SI system performance to relevant parties (see Section 3.1).",
		checks: ["evaluations.running", "agent_tests.red_teamed", "alerting.configured"],
	},
	// ------------------------------------------------------------ GOVERN 5
	"GOVERN-5.1": {
		title: "Creating stakeholder engagement processes",
		text: "Organizational policies and practices are in place to solicit feedback from relevant stakeholders regarding an SI system's potential impacts in accordance with organizational risk tolerance (see Section 1.2).",
	},
	"GOVERN-5.2": {
		title: "Ensuring stakeholder engagement",
		text: "Procedures enable the adjudication, prioritization, and incorporation of relevant stakeholder feedback into the design and/or implementation of an SI system.",
	},
	// ------------------------------------------------------------ GOVERN 6
	"GOVERN-6.1": {
		title: "Establishing third-party risk management processes",
		text: "Protocols are established to bridge transparency gaps in third-party components, perform TEVV on external products, and safeguard proprietary data.",
		checks: ["third_party.vendors", "intake.decisions", "accounts.company_only", "third_party.due_diligence", "third_party.contract_terms"],
	},
	"GOVERN-6.2": {
		title: "Establishing contingency plans for critical third parties",
		text: "Specific response processes are in place to mitigate failures or security incidents originating from third-party data or SI systems as required.",
	},
	// ------------------------------------------------------------ MAP 1
	"MAP-1.1": {
		title: "Defining operating context",
		text: "The system's purpose, operating and legal context, and user expectations are established. Typical considerations include: range of user expectations; impacts and risks across the SI lifecycle; assumptions and limitations; and available performance and risk measures (e.g., TEVV, system metrics).",
		checks: ["inventory.registered", "impact.assessed"],
		categories: ["coding_agent", "policy", "harness"],
	},
	"MAP-1.2": {
		title: "Incorporating operating context expertise",
		text: "Those involved in SI work have the necessary expertise (e.g., technical and domain knowledge) and bring an array of competencies for establishing context.",
	},
	"MAP-1.3": {
		title: "Defining mission and goals",
		text: "The organization's mission and goals for SI systems are established (e.g., purpose, scope, and intended outcomes).",
	},
	"MAP-1.4": {
		title: "Defining SI business value",
		text: "The business value or utility of the SI system within the context of SI system use is defined (or re-evaluated for existing systems).",
		checks: ["intake.decisions"],
		rationale: "Observed: requests to use SI state a purpose and justification and are decided by a reviewer.",
	},
	"MAP-1.5": {
		title: "Documenting risk tolerances",
		text: "Formal determination of specific organizational risk tolerances (see Section 1.2) as they relate to the SI system are made.",
	},
	"MAP-1.6": {
		title: "Defining and communicating user requirements",
		text: "System requirements are defined that incorporate (as applicable) human behavior, organizational dynamics, and end user protections in the context of SI risks (e.g., \"the system shall respect the privacy of its users\").",
	},
	// ------------------------------------------------------------ MAP 2
	"MAP-2.1": {
		title: "Defining SI system task and methodology",
		text: "A technical description is completed for the SI system's intended tasks, the methods/algorithms used to achieve them, and any known constraints.",
		checks: ["inventory.registered"],
		rationale: "Observed: each SI asset in use is recorded with its kind (model, agent, tool, application). The tasks it implements are attested.",
	},
	"MAP-2.2": {
		title: "Defining SI system utility and oversight needs",
		text: "The SI system's knowledge boundaries (limits) and the specific protocols for human-in-the-loop oversight and decision-making are specified.",
		checks: ["impact.assessed"],
	},
	"MAP-2.3": {
		title: "Applying scientific methodologies",
		text: "Scientific integrity and TEVV considerations are identified, including those related to experimental design, data collection and selection (e.g., availability, representativeness, suitability), system trustworthiness, and measurement integrity (e.g., construct validity).",
		checks: ["evaluations.running", "datasets.governed"],
		categories: ["evaluation"],
	},
	// ------------------------------------------------------------ MAP 3
	"MAP-3.1": {
		title: "Understanding benefits",
		text: "The potential benefits of an SI system's functionality and performance gains are identified to support organizational cost-benefit analysis.",
	},
	"MAP-3.2": {
		title: "Understanding costs",
		text: "The potential costs (e.g., financial, reputational, social) resulting from an SI system's loss of functionality or trustworthiness are examined and recorded.",
	},
	"MAP-3.3": {
		title: "Documenting application scope of the SI system",
		text: "A targeted application scope is specified based on the system's capability, established context, and SI system categorization.",
		checks: ["impact.assessed", "agents.authorized"],
	},
	"MAP-3.4": {
		title: "Defining operator proficiency",
		text: "Relevant technical standards and certifications are identified to support operator and practitioner proficiency in SI system performance and trustworthiness.",
	},
	"MAP-3.5": {
		title: "Establishing human oversight processes",
		text: "Processes for human oversight tailored to the application scope of the SI system are established in alignment with organizational priorities from the GOVERN function.",
		checks: ["oversight.sequence_policies", "oversight.coding_agents", "agents.authorized"],
		categories: ["coding_agent"],
	},
	// ------------------------------------------------------------ MAP 4
	"MAP-4.1": {
		title: "Understanding SI component-level risks",
		text: "An organizational approach for understanding the risks of SI system components (e.g., models, data, benchmarks, tools) is followed, including third-party dependencies and intellectual property infringement risks.",
		checks: ["third_party.vendors", "inventory.risk_rated", "intake.decisions", "datasets.governed"],
		categories: ["tool_misuse", "harness", "coding_agent"],
	},
	"MAP-4.2": {
		title: "Establish risk controls for SI system components",
		text: "A registry is established for internal risk controls that can mitigate risks from both proprietary and third-party SI components and technologies.",
		checks: ["models.approved_list", "third_party.key_hygiene", "data.governed_access", "datasets.governed"],
	},
	// ------------------------------------------------------------ MAP 5
	"MAP-5.1": {
		title: "Identifying risk likelihood and impacts",
		text: "The nature, probability, and severity of potential impacts are identified and mapped (e.g. through a risk assessment matrix – see NIST SP 800-30), informed by historical data, incident reports, and stakeholder feedback. This mapping supports organizational risk measurement and management (see Section 1.2 and 1.3). (See also GOVERN 4.2).",
		checks: ["impact.assessed", "inventory.risk_rated", "risks.managed"],
		categories: ["prompt_injection", "tool_misuse", "generation_health", "policy"],
		min_severity: "minor",
	},
	"MAP-5.2": {
		title: "Collecting feedback on SI system impacts",
		text: "Stakeholder engagement is conducted to capture and integrate feedback about positive, negative, and unanticipated impacts of the SI system.",
	},
	// ------------------------------------------------------------ MEASURE 1
	"MEASURE-1.1": {
		title: "Selecting and prioritizing measurements",
		text: "Metrics and measurement approaches for risks identified in the MAP function (see Section 4.2) are prioritized and selected for implementation, starting with the most significant SI risks, in accordance with organizational risk tolerance (see Section 1.2) and risk prioritization (see Section 1.3). Any risks or trustworthiness characteristics that cannot be measured are recorded.",
		checks: ["evaluations.running"],
		categories: ["evaluation", "generation_health", "harness"],
	},
	"MEASURE-1.2": {
		title: "Continuously improving measurement",
		text: "A recurring assessment and update cycle for metrics and measurement approaches is periodically conducted in accordance with organizational risk tolerance (see Section 1.2) incorporating real-world error reports and newly discovered impacts.",
	},
	"MEASURE-1.3": {
		title: "External assessment of measurement approaches",
		text: "Regular validation of measurement approaches is conducted by internal experts (not involved in the development) and/or independent assessors, including consultation with domain experts and impacted stakeholders.",
	},
	// ------------------------------------------------------------ MEASURE 2
	"MEASURE-2.1": {
		title: "Documenting measurement approaches",
		text: "Test sets, metrics, and details about the tools used during TEVV are recorded.",
		checks: ["evaluations.running", "agent_tests.red_teamed", "datasets.governed"],
	},
	"MEASURE-2.2": {
		title: "SI system evaluations involving human subjects",
		text: "Evaluations involving human subjects meet applicable requirements (e.g., human subject protection) and utilize representative populations.",
	},
	"MEASURE-2.3": {
		title: "Ensuring realistic measurement",
		text: "SI system performance and/or assurance criteria are measured under conditions that are similar to the deployment settings.",
		checks: ["evaluations.running"],
		categories: ["evaluation", "generation_health"],
	},
	"MEASURE-2.4": {
		title: "Monitoring deployed SI systems",
		text: "The functionality and behavior of the SI system and its components (see MAP 4) are monitored when in production (see Section 4.2).",
		checks: ["evaluations.running", "alerting.configured", "provenance.recorded", "copilot.interactions_recorded"],
		categories: ["generation_health", "span_error", "agent_loop"],
	},
	"MEASURE-2.5": {
		title: "Measuring validity and reliability",
		text: "The SI system is shown to be valid and reliable (see Section 3.1). Known limitations of the generalizability beyond the conditions under which the technology was developed are recorded.",
		checks: ["evaluations.running"],
		categories: ["evaluation", "generation_health"],
	},
	"MEASURE-2.6": {
		title: "Measuring safety",
		text: "The SI system is evaluated for safety (see Section 3.2), and its residual risk does not exceed the organizational risk tolerance. The SI system can fail safely (within organizational risk tolerance), particularly if made to operate beyond its knowledge limits. Safety metrics reflect system reliability and robustness, real-time monitoring, and response times for SI system failures.",
		checks: ["evaluations.running", "alerting.configured"],
		categories: ["span_error", "agent_loop", "tool_misuse"],
	},
	"MEASURE-2.7": {
		title: "Measuring security and resiliency",
		text: "The SI system is evaluated for security and resilience (see Section 3.3) to ensure the SI system's ability to withstand attacks and maintain function under stressful or adversarial conditions meets organizational requirements.",
		checks: ["injection.detection", "injection.detections", "third_party.key_hygiene", "agent_tests.red_teamed"],
		categories: ["prompt_injection", "tool_misuse"],
	},
	"MEASURE-2.8": {
		title: "Measuring accountability and transparency",
		text: "The SI system is evaluated for risks associated with accountability and transparency (see Section 3.4) to ensure organization adherence to required policies and applicable regulations (see GOVERN 1.1).",
		checks: ["audit.active", "provenance.recorded", "agents.owned"],
	},
	"MEASURE-2.9": {
		title: "Measuring interpretability and explainability",
		text: "The SI system is evaluated for explainability (see Section 3.5) and necessary SI actors can sufficiently understand how the SI system works within its context of use. The SI system is evaluated for interpretability (see Section 3.5) and necessary SI actors can sufficiently understand why the outputs of the SI system are produced within its context of use.",
	},
	"MEASURE-2.10": {
		title: "Measuring privacy",
		text: "The SI system is evaluated for privacy risks (see Section 3.6) and the effectiveness of data protection measures to ensure the SI system's ability to adhere to organizational policies and applicable regulations (see GOVERN 1.1).",
		checks: ["data_protection.enabled", "data_protection.violations", "data.governed_access", "data.lineage"],
		categories: ["policy", "coding_agent"],
		rationale: "Full content capture and secret-adjacent policy findings indicate privacy measurement gaps.",
	},
	"MEASURE-2.11": {
		title: "Measuring fairness and accuracy",
		text: "The SI system is evaluated for risks associated with fairness (see Section 3.7) and accuracy, including systematic error (see Section 3.8), to ensure organization adherence to required policies and applicable regulations (see GOVERN 1.1).",
		checks: ["evaluations.bias"],
		rationale: "Observed: a bias evaluation ran on the environment's SI output in the period. Whether that covers the fairness and systematic-error risks identified in MAP is attested. (2.0 folds the former 'Accurate with Systematic Error Managed' characteristic into this subcategory.)",
	},
	"MEASURE-2.12": {
		title: "Measuring resource-efficiency",
		text: "The SI system is evaluated for resource use and efficiency (e.g., energy, compute, resource consumption) in SI model training and in operations to inform subsequent cost-benefit analysis (see MAP 3.2).",
		checks: ["cost.budgeted"],
		rationale: "Observed: spend budgets measure AI resource use against configured limits. Energy and compute efficiency beyond spend is attested.",
	},
	"MEASURE-2.13": {
		title: "Evaluating measurement efficacy",
		text: "The TEVV process itself is evaluated to ensure that the chosen metrics and measurement approaches are/remain effective compared to emerging or alternative measurement approaches.",
	},
	// ------------------------------------------------------------ MEASURE 3
	"MEASURE-3.1": {
		title: "Tracking known and emerging risks",
		text: "In accordance with organizational risk tolerance (see Section 1.2), known risks are tracked and emerging SI risks are identified based on factors such as intended and actual performance in deployed contexts, expanded deployment contexts, or changes in SI system performance.",
		checks: ["risks.managed", "alerting.configured", "evaluations.running"],
		categories: ["evaluation", "generation_health", "agent_loop"],
	},
	"MEASURE-3.2": {
		title: "Qualitative risk tracking",
		text: "Qualitative assessment approaches are applied for risks that lack mature quantitative metrics or standardized measurement techniques.",
	},
	"MEASURE-3.3": {
		title: "Enabling feedback, appeal, and override",
		text: "Feedback processes for end users and external individuals and organizations to report problems and appeal system outcomes are established and inform risk tracking, risk metrics, and identification of new risks. Override of SI system outputs is tracked and measured.",
		checks: ["override.tracked"],
		rationale: "Observed: overrides of enforced spend controls are an appeal-and-decision flow recorded with who and when. Broader output-level appeal and override is attested.",
	},
	// ------------------------------------------------------------ MEASURE 4
	"MEASURE-4.1": {
		title: "Gathering feedback on measurement approaches",
		text: "Measurement approaches for identifying SI risks are verified through consultation with domain experts and other end users.",
	},
	"MEASURE-4.2": {
		title: "Gathering feedback on measurement results",
		text: "Measurement results regarding SI system trustworthiness in deployment context(s) and across the SI lifecycle are validated by relevant SI actors to confirm that the system's performance and trustworthiness align with its intended purpose.",
	},
	"MEASURE-4.3": {
		title: "Gathering feedback on real-world performance",
		text: "SI system measurement is informed by consultations with relevant SI actors and real-world performance data.",
	},
	// ------------------------------------------------------------ MANAGE 1
	"MANAGE-1.1": {
		title: "Authorizing the system",
		text: "Determinations regarding system authorization or re-authorization are made based on whether the SI system achieves its intended purposes and is ready for deployment or re-deployment.",
		checks: ["intake.decisions", "inventory.review", "impact.assessed"],
	},
	"MANAGE-1.2": {
		title: "Prioritizing risk responses",
		text: "SI risks are ranked based on impact, likelihood, and available mitigation resources or methods.",
		checks: ["risks.managed"],
	},
	"MANAGE-1.3": {
		title: "Responding to high-priority risks",
		text: "Responses for SI risks that are deemed high-priority by the organization (see Section 1.3) are implemented by mitigating, transferring, avoiding, or accepting those risks (see Section 4.2).",
		checks: ["risks.managed", "inventory.rejected_in_use", "models.unapproved_use"],
		categories: ["prompt_injection", "tool_misuse", "span_error", "agent_loop", "policy"],
		min_severity: "major",
	},
	"MANAGE-1.4": {
		title: "Tracking and communicating residual risk",
		text: "Residual risks (see Section 1.3) to both downstream acquirers of SI systems and end users are tracked and communicated in accordance with organizational policies and applicable regulation (see GOVERN 1.1).",
		checks: ["impact.assessed", "risks.managed"],
	},
	// ------------------------------------------------------------ MANAGE 2
	"MANAGE-2.1": {
		title: "Allocating resources",
		text: "Risk management resources are prioritized and allocated based on risk magnitude or likelihood to reduce potential negative impacts.",
	},
	"MANAGE-2.2": {
		title: "Ensuring sustained value",
		text: "Risk management controls and mechanisms are deployed and monitored throughout the SI system lifecycle to inform and sustain original benefit-risk determinations.",
		checks: ["evaluations.running", "inventory.review"],
	},
	"MANAGE-2.3": {
		title: "Responding to emerging risks",
		text: "The organization responds to emerging risks in accordance with the severity of the risk and organizational risk tolerance.",
		checks: ["alerting.configured", "risks.managed"],
		categories: ["span_error", "agent_loop", "prompt_injection"],
	},
	"MANAGE-2.4": {
		title: "Decommissioning or superseding SI systems",
		text: "Mechanisms are in place to supersede, disengage, or deactivate SI systems that exceed organizational risk tolerance or demonstrate performance or outcomes inconsistent with intended use.",
		checks: ["inventory.rejected_in_use", "models.unapproved_use", "oversight.sequence_policies"],
		categories: ["agent_loop", "prompt_injection", "tool_misuse"],
	},
	// ------------------------------------------------------------ MANAGE 3
	"MANAGE-3.1": {
		title: "Monitoring and responding to third-party risks",
		text: "SI benefits and risks from third-party resources are regularly monitored, and risk controls are applied.",
		checks: ["third_party.vendors", "third_party.key_hygiene", "models.approved_list", "models.unapproved_use", "accounts.company_only", "third_party.due_diligence"],
	},
	"MANAGE-3.2": {
		title: "Monitoring pre-trained model risks",
		text: "Changes to pre-trained models that are used for SI system development are monitored.",
		checks: ["models.approved_list", "models.unapproved_use"],
		rationale: "Observed: which pre-trained models may be called is set and enforced, and calls outside the list are caught. Monitoring of models used to develop systems is attested.",
	},
	// ------------------------------------------------------------ MANAGE 4
	"MANAGE-4.1": {
		title: "Post-deployment risk management",
		text: "Post-deployment SI system monitoring plans are implemented, including mechanisms for capturing and evaluating input from users and other relevant SI actors, appeal and override, decommissioning, incident response, recovery, and change management.",
		checks: ["evaluations.running", "alerting.configured", "audit.active", "provenance.recorded", "transports.controlled"],
		categories: ["generation_health", "evaluation", "harness", "coding_agent"],
	},
	"MANAGE-4.2": {
		title: "Continuously improving SI systems",
		text: "Continual improvements to manage SI system risks are integrated into SI system updates and communicated to stakeholders.",
	},
	"MANAGE-4.3": {
		title: "Incident response",
		text: "Incidents and errors are communicated to impacted stakeholders and other relevant SI actors. Processes for tracking, responding to, and recovering from incidents and errors are followed.",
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

/**
 * SHIELD: draft pack. Registered as `draft: true` and intentionally NOT added
 * to the active `POLICY_PACKS` registry in `index.ts`; it is exposed through
 * `DRAFT_POLICY_PACKS` only, so it never affects live scoring or exports until
 * SP 2400-101 is finalized.
 */
export const nistSiRmfPack = definePolicyPack({
	id: "nist-si-rmf",
	framework: "nist_si_rmf",
	version: "2.0.0-ipd",
	attestable: true,
	draft: true,
	source: NIST_SI_RMF_SOURCE,
	groups: GROUPS,
	controls,
});
