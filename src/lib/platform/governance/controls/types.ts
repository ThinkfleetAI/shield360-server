// SHIELD: control status by framework — the shapes.
//
// Each framework control is backed by evidence checks that read what the
// platform already observes for one environment (database config). A check
// answers met, gap, no evidence or not applicable, with a short reason, the
// counts behind it, the period it covers and links to the pages that show the
// evidence. A control's status is the worst of its applicable checks.
//
// The report is built to be exported as it is: ids are stable, every check
// carries its period and evidence links, and the report carries when it was
// generated. Kept free of server imports so the screens can use it too.

import type { GovernanceFindingCategory, GovernancePolicyFramework } from "@/types/governance-report";
// SHIELD: EU AI Act — applicability derived from the organisation's roles and systems.
import type { DerivedApplicability } from "@/lib/platform/governance/eu-ai-act/types";
// SHIELD: control status history.
import type { ControlHistoryReport } from "./history-model";

export const CHECK_STATUSES = ["met", "gap", "no_evidence", "not_applicable"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

/** Every evidence check the registry knows. Ids are stable: exports and later PDFs refer to them. */
export const EVIDENCE_CHECK_IDS = [
	"inventory.registered",
	"inventory.ownership",
	"inventory.review",
	"inventory.risk_rated",
	"inventory.rejected_in_use",
	"models.approved_list",
	"models.unapproved_use",
	"data_protection.enabled",
	"data_protection.violations",
	"injection.detection",
	"injection.detections",
	"audit.active",
	"retention.configured",
	"alerting.configured",
	"evaluations.running",
	"oversight.sequence_policies",
	"oversight.coding_agents",
	"third_party.vendors",
	"third_party.key_hygiene",
	// SHIELD: third-party vendor oversight — vendors have current due diligence, and contracts with audit and cooperation terms.
	"third_party.due_diligence",
	"third_party.contract_terms",
	// SHIELD: activity provenance — AI agents' actions are recorded with who, what and on whose authority.
	"provenance.recorded",
	// SHIELD: developer standards — what connected repositories' own settings say (ai-code/repo-posture.ts).
	"repo.branch_protection",
	"repo.required_reviews",
	"repo.codeowners",
	"repo.secret_scanning",
	"repo.dependency_alerts",
	"repo.code_scanning",
	// SHIELD: code security — shield360 scan lists the AI components in apps' code, and severe findings are triaged.
	"code.ai_bom",
	"code.findings_triaged",
	// SHIELD: AI intake — requests to use AI are decided by a reviewer, in time.
	"intake.decisions",
	// SHIELD: AI system impact assessments — every in-scope AI system has a current approved assessment.
	"impact.assessed",
	// SHIELD: AI account identity — AI tools are used through the company's accounts, not personal ones.
	"accounts.company_only",
	// SHIELD: agent data gateway — data reaching agents is classified, authorized and recorded.
	"data.governed_access",
	// SHIELD: data lineage — data flows to AI are traced and every sensitive classification seen has an owner.
	"data.lineage",
	// SHIELD: dataset registry — datasets feeding in-scope AI systems are owned, sourced, licensed, classified, examined (EU AI Act Art. 10) and approved.
	"datasets.governed",
	// SHIELD: agent authorization — every live agent has an owner, a purpose and a current access review.
	"agents.authorized",
	// SHIELD: agent identity coverage — every AI agent, gateway or not, has an owner who is still an active member.
	"agents.owned",
	// SHIELD: transports — changes to AI artifacts reach an environment only through an approved transport.
	"transports.controlled",
	// SHIELD: Microsoft 365 Copilot — its interactions are recorded from the audit log or interaction history.
	"copilot.interactions_recorded",
	// SHIELD: agent tests red teaming — every target was red-teamed recently and no critical test fails.
	"agent_tests.red_teamed",
	// SHIELD: AI risk register — live risks are owned, reviewed on time and treated (NIST AI RMF MANAGE 1).
	"risks.managed",
	// SHIELD: bias evaluations — a bias evaluation ran on the environment's AI output (NIST AI RMF MEASURE 2.11).
	"evaluations.bias",
	// SHIELD: resource-efficiency — per-entity spend limits are configured and enforced (SI RMF 2.0 MEASURE 2.12).
	"cost.budgeted",
	// SHIELD: feedback, appeal and override — overrides of enforced spend controls are requested, decided and recorded (SI RMF 2.0 MEASURE 3.3).
	"override.tracked",
	// SHIELD: EU AI Act — logs are kept at least six months (Art. 19(1), 26(6)).
	"logs.retained_six_months",
	// SHIELD: EU AI Act — the organisation's own records (governance/eu-ai-act).
	"eu.literacy",
	"eu.prohibited_screening",
	"eu.classified",
	"eu.tech_docs",
	"eu.fria",
	"eu.registration",
	"eu.transparency",
	"eu.incidents",
] as const;
export type EvidenceCheckId = (typeof EVIDENCE_CHECK_IDS)[number];

/** The per-trace finding categories, rolled up over the period for one control. */
export const FINDINGS_CHECK_ID = "findings.rollup" as const;
/** SHIELD: Statement of Applicability — what a person attested about the control (soa.ts). */
export const ATTESTATION_CHECK_ID = "soa.attestation" as const;
export type CheckId = EvidenceCheckId | typeof FINDINGS_CHECK_ID | typeof ATTESTATION_CHECK_ID;

// ---------------------------------------------------------------- SHIELD: Statement of Applicability

export const APPLICABILITY = ["undecided", "applicable", "not_applicable"] as const;
export type Applicability = (typeof APPLICABILITY)[number];

export const SOA_LIMITS = {
	justification: 2000,
	owner: 200,
	evidenceRef: 2000,
	reviewedBy: 200,
	cadenceMinDays: 1,
	cadenceMaxDays: 1825,
	defaultCadenceDays: 365,
} as const;

/** One control's Statement of Applicability entry, as the screens and exports carry it. */
export type SoaEntry = {
	framework: GovernancePolicyFramework;
	controlId: string;
	applicability: Applicability;
	/** Why the control does not apply; required when it does not. */
	justification: string;
	/** The person or team accountable for the control; free text. */
	owner: string;
	/** Where the evidence is: a URL or a note. Never a file. */
	evidenceRef: string;
	reviewCadenceDays: number;
	lastReviewedAt: string | null;
	/** Who carried out the last review; free text. */
	reviewedBy: string;
	/** When the next review is due; null until the first review. */
	reviewDueAt: string | null;
	updatedAt: string | null;
};

/** The areas the evidence is read from; a failed read names its area here. */
export const EVIDENCE_SOURCES = [
	"inventory",
	"approved_models",
	"enforcement",
	"violations",
	"audit",
	"retention",
	"alerts",
	"evaluations",
	"sequence_policies",
	"coding_agents",
	"gateway",
	"devices",
	"provenance",
	// SHIELD: developer standards — repository posture kept on the scanner connectors.
	"repo_posture",
	// SHIELD: code security — the latest shield360 scan of each target (lib/security/code/governance.ts).
	"code_scans",
	// SHIELD: Statement of Applicability entries.
	"soa",
	// SHIELD: AI intake requests and their decisions.
	"intake",
	// SHIELD: AI system impact assessments (impact/records.ts).
	"impact_assessments",
	// SHIELD: AI account identity (ai-accounts/signals.ts).
	"ai_accounts",
	// SHIELD: agent data gateway (data-gateway/store.ts).
	"data_gateway",
	// SHIELD: data lineage and the classification catalog (data-lineage/catalog.ts).
	"data_lineage",
	// SHIELD: the dataset registry (datasets/store.ts).
	"datasets",
	// SHIELD: third-party vendor oversight records and the procurement standard (governance/vendors).
	"vendors",
	// SHIELD: agent authorization (agent-authorization/evidence.ts).
	"agent_authorization",
	// SHIELD: transports between environments (governance/transports).
	"transports",
	// SHIELD: Microsoft 365 Copilot (m365-copilot/read.ts).
	"m365_copilot",
	// SHIELD: agent tests red teaming (agent-tests/evidence.ts).
	"agent_tests",
	// SHIELD: the AI risk register (risk/records.ts).
	"risk_register",
	// SHIELD: EU AI Act records (eu-ai-act/evidence.ts).
	"eu_ai_act",
	// SHIELD: spend budgets and their overrides (budgets/enforcement) — SI RMF 2.0 resource-efficiency and override tracking.
	"budgets",
] as const;
export type EvidenceSourceId = (typeof EVIDENCE_SOURCES)[number];

export const PERIODS = ["7d", "30d", "90d"] as const;
export type PeriodId = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: PeriodId = "30d";
export const PERIOD_DAYS: Record<PeriodId, number> = { "7d": 7, "30d": 30, "90d": 90 };

export type Period = { start: string; end: string };

/**
 * The default targets a check is measured against. One object, so a later
 * change can make them configurable per organisation. Rejected AI in use and
 * lapsed decisions are explicit policy breaches: any at all is a gap.
 */
export const CONTROL_TARGETS = {
	/** Share of active, non-retired assets with an owner. */
	ownedPercent: 90,
	/** Share of active, non-retired assets reviewed within `reviewMaxAgeDays`. */
	reviewedPercent: 80,
	reviewMaxAgeDays: 365,
	/** Most rejected assets that may be in use, and decisions that may have lapsed. */
	rejectedInUseMax: 0,
	/** SHIELD: activity provenance — share of agents' actions that name the agent and whose authority they acted under. */
	provenanceAttributedPercent: 95,
	decisionsExpiredMax: 0,
	/** SHIELD: developer standards — approving reviews a change to the default branch needs. */
	requiredApprovalsMin: 1,
	/** A repository read older than this is not current evidence. */
	repoPostureMaxAgeDays: 7,
	/** A code-scanning analysis older than this does not show the code is being analysed. */
	codeScanningMaxAgeDays: 30,
	/** SHIELD: agent tests red teaming — a red-team run older than this does not show the target is still tested. */
	redTeamMaxAgeDays: 30,
	/** SHIELD: EU AI Act Art. 19(1), 26(6) — logs are kept at least six months (183 days). */
	logRetentionMinDays: 183,
} as const;
export type ControlTargets = typeof CONTROL_TARGETS;

export type EvidenceLink = { label: string; href: string };

export type CheckResult = {
	id: CheckId;
	title: string;
	status: CheckStatus;
	reason: string;
	/** The numbers behind the status, by stable key. */
	counts: Record<string, number>;
	/** The period the evidence covers; the inventory covers its own lookback. */
	period: Period;
	/** Where the evidence is read from. */
	sources: EvidenceSourceId[];
	evidence: EvidenceLink[];
	/**
	 * SHIELD: compliance per app — on a report for one app, whether the check
	 * read that app's own data or the environment's as a whole (scope.ts).
	 * Absent on an environment report.
	 */
	scope?: CheckScope;
};

// ---------------------------------------------------------------- SHIELD: compliance per app

/** Where one check's evidence came from on a report for one app. */
export const CHECK_SCOPES = ["app", "organization"] as const;
export type CheckScope = (typeof CHECK_SCOPES)[number];

/**
 * One application (an inventory asset sending traces), identified by its
 * asset key and the service name its spans carry. Always resolved on the
 * server from the environment's own inventory, never taken from a request.
 */
export type AppScope = { kind: "app"; assetKey: string; serviceName: string; name: string };

/** What a report for one app says about its scope: the app, and which sources were read for it alone. */
export type ReportScope = AppScope & {
	/** Sources read for the app alone (its spans, evaluations, guard and injection events, inventory record, assessments, risks, EU AI Act classification). */
	appSources: EvidenceSourceId[];
	/** Sources that cannot be narrowed to one app; their checks speak for the whole environment. */
	organizationWideSources: EvidenceSourceId[];
};

export type ControlStatusRow = {
	/** `<pack id>/<control id>`, stable across releases. */
	id: string;
	framework: GovernancePolicyFramework;
	controlId: string;
	title: string;
	rationale?: string;
	findingCategories: GovernanceFindingCategory[];
	status: CheckStatus;
	checks: CheckResult[];
	/**
	 * SHIELD: the control's Statement of Applicability entry, on an attestable
	 * framework. Not applicable leaves the control out of the status.
	 */
	soa?: SoaEntry;
	/** SHIELD: true when no observed evidence check backs the control; it is attested only. */
	attestedOnly?: boolean;
	/** SHIELD: the framework's own wording of the control, where the pack carries it (NIST AI RMF). */
	text?: string;
	/** SHIELD: the group (e.g. NIST AI RMF category `GOVERN-1`) the control sits in. */
	group?: string;
	/** SHIELD: not met, but at least one of its applicable checks is: partly evidenced. */
	partial?: boolean;
	/**
	 * SHIELD: EU AI Act — whether the control applies, derived from the
	 * organisation's roles and systems. Undecided entries take a derived
	 * "not applicable"; a person's own decision always wins.
	 */
	derived?: DerivedApplicability;
};

/** SHIELD: a heading controls are grouped under (a NIST AI RMF function, or a category within one). */
export type ControlGroup = { id: string; title: string; parent?: string };

/** SHIELD: where a framework's controls are taken from, cited in exports. */
export type FrameworkSource = {
	title: string;
	publisher: string;
	document: string;
	version: string;
	published: string;
	url: string;
	tables?: string;
};

/**
 * SHIELD: how completely an attestable framework is covered. Every control
 * has a status; `observed` are backed by at least one observed check as well
 * as the attestation, `attestedOnly` by the attestation alone; `decided` have
 * an applicability recorded (applicable or not applicable).
 */
export type FrameworkCoverage = {
	controls: number;
	withStatus: number;
	observed: number;
	attestedOnly: number;
	decided: number;
	notApplicable: number;
	partial: number;
};

export type StatusSummary = Record<CheckStatus, number> & { total: number };

export type FrameworkSummary = {
	id: GovernancePolicyFramework;
	packId: string;
	name: string;
	version: string;
	summary: StatusSummary;
	/** SHIELD: the framework has a Statement of Applicability. */
	attestable?: boolean;
	/** SHIELD: coverage of an attestable framework. */
	coverage?: FrameworkCoverage;
};

export type FrameworkControls = FrameworkSummary & {
	controls: ControlStatusRow[];
	/** SHIELD: the headings the controls are grouped under, outermost first. */
	groups?: ControlGroup[];
	/** SHIELD: the published document the controls are taken from. */
	source?: FrameworkSource;
};

export type ControlsReport = {
	schemaVersion: 1;
	generatedAt: string;
	period: Period & { id: PeriodId };
	disclaimer: string;
	/** The targets the checks were measured against. */
	targets: ControlTargets;
	/** Every framework with its counts, for the tabs. */
	frameworks: FrameworkSummary[];
	/** The selected framework's controls. */
	framework: FrameworkControls;
	/** Evidence sources that could not be read; their checks say no evidence. */
	unavailable: EvidenceSourceId[];
	/** SHIELD: whether the caller may change Statement of Applicability entries (the route checks again). */
	canManageSoa?: boolean;
	/** SHIELD: compliance per app — present when the report is for one app. */
	scope?: ReportScope;
	/** SHIELD: no computer is enrolled in the organisation: Collector-only checks are not applicable (scope.ts). */
	sdkOnly?: boolean;
};

export type ControlsExport = Omit<ControlsReport, "framework" | "frameworks"> & {
	environment: { databaseConfigId: string };
	frameworks: FrameworkControls[];
	/** SHIELD: control status history — each control's recorded days over the range (history-model.ts). */
	history?: ControlsExportHistory;
};

/** SHIELD: control status history in the export: the range, and each framework's controls over it. */
export type ControlsExportHistory = {
	from: string;
	to: string;
	firstRecordedDay: string | null;
	/** Days of evidence behind presence checks, and behind breach checks (history-model.ts). */
	presenceWindowDays: number;
	breachWindowDays: number;
	retentionDays: number;
	frameworks: ControlHistoryReport[];
};
