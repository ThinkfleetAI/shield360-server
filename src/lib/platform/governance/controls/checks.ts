// SHIELD: control status by framework — the evidence checks.
//
// Pure: each check reads the evidence snapshot (sources.ts reads it once per
// request) and answers met | gap | no_evidence | not_applicable with a short
// reason, its counts, its period and links to the pages that show the
// evidence. A source that could not be read is null in the snapshot, and every
// check that needs it answers no evidence with the reason "unavailable"; the
// rest of the page is still built.

import getMessage from "@/constants/messages";
import { AI_GUARD_KINDS, type AiGuardAction } from "@/lib/platform/collector/ai-guard";
import { ENFORCEMENT_CHANNELS, sensitiveAction, type EnforcementChannel, type EnforcementSettings } from "@/lib/platform/collector/enforcement-settings";
import { RULE_TYPE_DEFINITIONS, isRuleType } from "@/lib/alerts/rules/types";
import { POLICY_LINKS, POLICY_TABS, policyTabLink } from "@/lib/platform/collector/policy-links";
import type { InventorySummary } from "@/lib/platform/governance/inventory/types";
import type { GovernanceFindingCategory } from "@/types/governance-report";
import type { FeedCategory, FeedCounts } from "@/lib/platform/compliance/violations-feed";
// SHIELD: developer standards — repository posture.
import type { RepoPosture } from "@/lib/platform/ai-code/repo-posture";
// SHIELD: AI system impact assessments.
import { coverage, type CoverageRow } from "@/lib/platform/governance/impact/scope";
// SHIELD: EU AI Act.
import type { EuEvidence } from "@/lib/platform/governance/eu-ai-act/evidence";
import { friaRequired, providedHighRisk, registrationRequired, transparencyTriggered } from "@/lib/platform/governance/eu-ai-act/applicability";
import { annexIvRows, missingItems, type TechDocContext } from "@/lib/platform/governance/eu-ai-act/tech-doc";
import { TRANSPARENCY_ITEMS, euTabHref, type DerivedApplicability, type EuSystem } from "@/lib/platform/governance/eu-ai-act/types";
// SHIELD: dataset registry.
import { dataDocumented, type DatasetCheckRow } from "@/lib/platform/datasets/evidence";
// SHIELD: third-party vendor oversight.
import type { VendorEvidence } from "@/lib/platform/governance/vendors/assess";
// SHIELD: code security — what shield360 scan shows the controls.
import type { CodeScanEvidence } from "@/lib/security/code/governance";
// SHIELD: log retention — where the EU AI Act logs preset is applied.
import { LOG_RETENTION_PRESET_HREF } from "@/lib/platform/retention/log-retention";
import {
	CONTROL_TARGETS,
	FINDINGS_CHECK_ID,
	type CheckId,
	type CheckResult,
	type CheckStatus,
	type EvidenceCheckId,
	type EvidenceLink,
	type EvidenceSourceId,
	type Period,
	type SoaEntry,
	// SHIELD: compliance per app.
	type AppScope,
} from "./types";
import { vulnerabilitiesHref } from "@/lib/security/vulnerabilities/links";

// ---------------------------------------------------------------- evidence

export type SensitiveChannelCoverage = {
	channel: EnforcementChannel;
	/** Kinds of sensitive data the channel acts on (anything but off). */
	kindsOn: number;
	kindsTotal: number;
	/** The strongest action the channel takes on any kind. */
	strongest: AiGuardAction;
};

/** What the platform observed for one environment, read once per request. Null: could not be read. */
export type ControlEvidence = {
	now: Date;
	window: { start: Date; end: Date };
	inventory: {
		lookbackDays: number;
		summary: InventorySummary;
		/** Assets not retired: the ones that want a rating. */
		current: number;
		rated: number;
		/** Active, non-retired assets, and how many have an owner. */
		ownership: { assets: number; owned: number };
		/** Active, non-retired assets, and how many were reviewed within the review age target. */
		review: { assets: number; reviewed: number };
		vendors: { total: number; owned: number; decided: number };
		keys: { total: number; withIssues: number };
		/** False when key hygiene could not be read with the inventory. */
		keyHygieneRead: boolean;
		/** SHIELD: AI system impact assessments — keys of the assets that need one (impact/scope.ts). */
		impactScope?: string[];
	} | null;
	approvedModels: { enabled: boolean; providers: number; models: number } | null;
	enforcement: {
		approvedModelsMode: string;
		sensitive: SensitiveChannelCoverage[];
		injectionMode: string;
		gatewayInjectionMode: string;
		agentGuard: string;
	} | null;
	violations: Partial<Record<FeedCategory, FeedCounts>> | null;
	audit: { records: number } | null;
	/**
	 * SHIELD: `traceRetentionDays` — how long traces are kept (EU AI Act Art.
	 * 19(1), 26(6)); null when indefinitely, absent when it was not read.
	 */
	retention: { sources: number; activeHolds: number; traceRetentionDays?: number | null } | null;
	alerts: AlertCoverage | null;
	evaluations: { configured: boolean; auto: boolean; byType: { evaluation: string; runs: number; flagged: number }[] } | null;
	sequencePolicies: { total: number; active: number; blocking: number } | null;
	codingAgents: { sessions: number; permissionsBypassed: number; captureReduced: number; subagentFanout: number } | null;
	gateway: { total: number; denied: number } | null;
	/** Enrolled devices of each kind seen in the period: whether a channel is in use. */
	devices: { machine: number; browser: number; proxy: number } | null;
	/**
	 * SHIELD: activity provenance — agents' actions recorded in the period, and
	 * how many name the agent and whose authority they acted under.
	 */
	provenance: {
		actions: number;
		attributed: number;
		/**
		 * SHIELD: activity provenance integrity — the period's records re-hashed
		 * and their hash chain and signed checkpoints checked; null when it
		 * could not be read.
		 */
		integrity?: {
			ok: boolean;
			checked: number;
			firstBrokenSeq: string | null;
			checkpointsValid: number;
			checkpointFailures: number;
			/** Lawfully erased and expired by policy: reported, never a gap. */
			erased?: number;
			expired?: number;
			/** SHIELD: reserved but never stored (write_failed tombstones): a data-loss warning, never a gap. */
			writeFailed?: number;
		} | null;
		/** SHIELD: recording is switched off (PROVENANCE_ENABLED): the check is not applicable. */
		disabled?: boolean;
	} | null;
	/**
	 * SHIELD: developer standards — the GitHub repositories connected to the
	 * environment's project and environment, each with its last posture read.
	 * Optional so evidence built before it existed still type-checks; absent
	 * reads as "could not be read".
	 */
	repoPosture?: { repositories: RepoPostureEvidence[] } | null;
	/**
	 * SHIELD: Statement of Applicability entries, by framework and control id.
	 * Optional for the same reason; absent reads as no entries, null as
	 * "could not be read".
	 */
	soa?: Partial<Record<string, Record<string, SoaEntry>>> | null;
	/**
	 * SHIELD: AI intake — the environment's requests: how many there are, how
	 * many were decided, and how many wait for a reviewer, within the review
	 * target and past it. Optional, absent reads as no requests; null as
	 * "could not be read".
	 */
	intake?: { total: number; decided: number; waiting: number; overdue: number; reviewTargetDays: number } | null;
	/**
	 * SHIELD: AI account identity — readings of which account each AI tool is
	 * signed in to, counted by kind. Optional, absent reads as no readings;
	 * null as "could not be read".
	 */
	aiAccounts?: { total: number; company: number; personal: number; otherOrg: number; unknown: number; riskPeople: number } | null;
	/**
	 * SHIELD: AI system impact assessments — each approved or in-review
	 * version's asset, status and next review date. Optional for the same
	 * reason; absent or null reads as "could not be read".
	 */
	impactAssessments?: CoverageRow[] | null;
	/**
	 * SHIELD: agent data gateway — the data dictionary's coverage and the
	 * governed reads recorded in the window. Optional, absent reads as no
	 * dictionary; null as "could not be read".
	 */
	dataGateway?: { tables: number; columns: number; unconfirmed: number; authorizations: number; accesses: number; denied: number } | null;
	/**
	 * SHIELD: data lineage — the period's traced data flows (data gateway, MCP
	 * gateway, guards), the classifications seen in them and the sensitive ones
	 * with no owner in the classification catalog. Optional, absent reads as no
	 * flows; null as "could not be read".
	 */
	dataLineage?: { flows: number; classifications: number; unowned: string[]; blocked: number; masked: number } | null;
	/**
	 * SHIELD: dataset registry — each registered dataset: its status, the AI
	 * systems it is linked to and what it still lacks to be governed. Optional,
	 * absent reads as an empty register; null as "could not be read".
	 */
	datasets?: DatasetCheckRow[] | null;
	/**
	 * SHIELD: third-party vendor oversight — every vendor recorded or seen by
	 * the AI inventory, judged against the procurement standard in force (or
	 * the default baseline). Optional, absent reads as no vendors; null as
	 * "could not be read".
	 */
	vendors?: VendorEvidence | null;
	/**
	 * SHIELD: agent authorization — live agents, how many are enrolled with an
	 * owner and purpose, unenrolled ones holding access, overdue reviews, and
	 * the period's reviews and decisions. Absent reads as no agents; null as
	 * "could not be read".
	 */
	agentAuthorization?: {
		agents: number;
		enrolled: number;
		unenrolled: number;
		overdueReviews: number;
		reviews: number;
		decisions: { allow: number; deny: number; needsApproval: number };
		/** SHIELD: inbound agents — the period's inbound decisions (other organisations' agents checked here). */
		inbound?: { decisions: number; denied: number; blocked: number; operators: number };
	} | null;
	/**
	 * SHIELD: agent identity coverage — every agent (gateway agents and those
	 * the inventory saw: coding agents, agents sending traces, Copilot), how
	 * many have an active owner, none, or one who left (orphaned), and the
	 * names of those without one. `inventoryRead` false: only gateway agents
	 * were checked. Absent reads as no agents; null as "could not be read".
	 */
	agentOwnership?: {
		agents: number;
		owned: number;
		ownerless: number;
		orphaned: number;
		unlinked: number;
		inventoryRead: boolean;
		gaps: { name: string; state: "none" | "orphaned" }[];
	} | null;
	/**
	 * SHIELD: transports — the transports into or out of the environment: how
	 * many, released, rolled back, waiting for approval (and past the target),
	 * and released without a second person's approval. Optional, absent reads
	 * as no transports; null as "could not be read".
	 */
	transports?: { total: number; released: number; rolledBack: number; waiting: number; overdue: number; unapprovedReleases: number; reviewTargetDays: number } | null;
	/**
	 * SHIELD: code security — the latest shield360 scan of each target: how
	 * many are current, the AI components they list, and the critical and high
	 * findings and secrets left open. Absent reads as no scans; null as "could
	 * not be read".
	 */
	codeScans?: CodeScanEvidence | null;
	/**
	 * SHIELD: Microsoft 365 Copilot — the environment's connectors, how many
	 * read interactions (audit log or interaction history) and whether those
	 * last synced, the licences, and the window's interactions. Optional,
	 * absent reads as no connector; null as "could not be read".
	 */
	m365Copilot?: { connectors: number; auditOn: number; failing: number; licensed: number; interactions: number; labelled: number } | null;
	/**
	 * SHIELD: agent tests red teaming — the environment's targets, how many had
	 * a red-team run with results in the `maxAgeDays` before the window's end,
	 * and how many fail a critical-severity test in the latest red-team run of
	 * a suite. Optional, absent reads as no targets; null as "could not be read".
	 */
	agentTests?: {
		targets: number;
		redTeamed: number;
		missing: number;
		criticalFailing: number;
		criticalFailures: number;
		runs: number;
		maxAgeDays: number;
		/** SHIELD: targets whose red-team runs used templated, model-generated and multi-turn attacks. */
		coverage?: { templated: number; generated: number; multiTurn: number };
	} | null;
	/**
	 * SHIELD: AI risk register — the environment's risks: how many, how many
	 * are live (open or being treated), and of the live ones how many have no
	 * owner, are past their review date, or are high or critical with no
	 * treatment chosen; and accepted risks whose acceptance has lapsed.
	 * Optional, absent reads as an empty register; null as "could not be read".
	 */
	riskRegister?: { total: number; live: number; unowned: number; overdueReview: number; untreatedHigh: number; acceptanceLapsed: number } | null;
	/**
	 * SHIELD: spend budgets and their overrides (budgets/enforcement) — the
	 * enabled budgets, how many actually enforce (warn/throttle/block, not
	 * alert-only), how many scope to a single entity (team, person, tool,
	 * model or key) rather than the whole project, and the window's override
	 * requests and decisions. Evidences SI RMF 2.0 resource-efficiency
	 * (MEASURE-2.12) and feedback/appeal/override (MEASURE-3.3). Absent reads
	 * as no budgets; null as "could not be read".
	 */
	budgets?: { total: number; enforcing: number; perEntity: number; scopes: number; overrideRequests: number; overrideDecisions: number } | null;
	/**
	 * SHIELD: EU AI Act — the organisation's roles, its classified systems,
	 * the AI requests' Art. 5 screening, serious incidents, literacy coverage
	 * and approved impact assessments (eu-ai-act/evidence.ts). Absent or null
	 * reads as "could not be read".
	 */
	euAiAct?: EuEvidence | null;
	/**
	 * SHIELD: whether each control applies, derived by framework and control
	 * id (eu-ai-act/applicability.ts). Absent: nothing is derived.
	 */
	derivedApplicability?: Partial<Record<string, Record<string, DerivedApplicability>>>;
	/**
	 * SHIELD: compliance per app — the evidence was read for one app where a
	 * source can be narrowed to it (scope.ts). Absent: the environment's.
	 */
	scope?: AppScope | null;
	/**
	 * SHIELD: SDK-only monitoring — the organisation has no enrolled computer
	 * (Collector, browser extension or AI proxy), so checks that only a
	 * Collector could evidence are not applicable (scope.ts). Absent or false:
	 * as before.
	 */
	sdkOnly?: boolean;
};

/** SHIELD: developer standards — one connected repository and its last posture read. */
export type RepoPostureEvidence = {
	repoKey: string;
	/** When the last read was attempted; null when it never was. */
	readAt: string | null;
	ok: boolean;
	message?: string;
	posture: RepoPosture | null;
};

// ---------------------------------------------------------------- helpers the sources use

const STRENGTH: Record<AiGuardAction, number> = { off: 0, warn: 1, mask: 2, block: 3 };

/** What each channel does with sensitive data under the effective policy. */
export function sensitiveCoverage(settings: EnforcementSettings): SensitiveChannelCoverage[] {
	return ENFORCEMENT_CHANNELS.map((channel) => {
		let kindsOn = 0;
		let strongest: AiGuardAction = "off";
		for (const kind of AI_GUARD_KINDS) {
			const action = sensitiveAction(settings, channel, kind);
			if (action !== "off") kindsOn += 1;
			if (STRENGTH[action] > STRENGTH[strongest]) strongest = action;
		}
		return { channel, kindsOn, kindsTotal: AI_GUARD_KINDS.length, strongest };
	});
}

/** Alert kinds that speak to AI governance, as lib/alerts/kinds.ts names them. */
export const GOVERNANCE_ALERT_KINDS = [
	"guard.blocked",
	"guard.sensitive_data",
	"prompt_injection.detected",
	"models.unapproved_use",
	"policy.violation",
	"inventory.first_seen",
	"inventory.new_asset",
	"inventory.decision_expired",
	"inventory.rejected_in_use",
	"collector.tamper",
	"evaluation.failures",
	"gateway.denied",
	"auth.failed_sign_ins",
] as const;

export type AlertRuleInput = { type: string; params: unknown; channelIds: string[] };
export type AlertCoverage = { rules: number; channels: number; coveredKinds: string[] };

/**
 * Which governance alert kinds reach a person: an enabled rule (the caller
 * passes only those) that raises or routes the kind, with at least one
 * enabled channel.
 */
export function governanceAlertCoverage(rules: AlertRuleInput[], enabledChannelIds: Iterable<string>): AlertCoverage {
	const enabled = new Set(enabledChannelIds);
	const covered = new Set<string>();
	const channels = new Set<string>();
	let counted = 0;
	for (const rule of rules) {
		const live = (rule.channelIds || []).filter((id) => enabled.has(id));
		if (!live.length || !isRuleType(rule.type)) continue;
		let kinds: string[] = [];
		if (rule.type === "event") {
			const raw = (rule.params as { kinds?: unknown })?.kinds;
			const listed = Array.isArray(raw) ? raw.filter((k): k is string => typeof k === "string") : [];
			kinds = listed.includes("*") ? [...GOVERNANCE_ALERT_KINDS] : listed;
		} else {
			const kind = RULE_TYPE_DEFINITIONS[rule.type].kind;
			kinds = kind ? [kind] : [];
		}
		const governance = kinds.filter((k) => (GOVERNANCE_ALERT_KINDS as readonly string[]).includes(k));
		if (!governance.length) continue;
		counted += 1;
		for (const k of governance) covered.add(k);
		for (const id of live) channels.add(id);
	}
	return { rules: counted, channels: channels.size, coveredKinds: GOVERNANCE_ALERT_KINDS.filter((k) => covered.has(k)) };
}

// ---------------------------------------------------------------- building results

const iso = (d: Date) => d.toISOString();
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
/** A share shown against a target: rounded down, so a share below the target never reads as reaching it. */
const shown = (part: number, whole: number) => (whole ? Math.floor((part / whole) * 100) : 0);
/** Whether part/whole reaches a percentage target, without rounding. */
export const meetsTarget = (part: number, whole: number, percent: number) => whole > 0 && part * 100 >= percent * whole;

function windowOf(e: ControlEvidence): Period {
	return { start: iso(e.window.start), end: iso(e.window.end) };
}

function inventoryPeriod(e: ControlEvidence): Period {
	const days = e.inventory?.lookbackDays ?? 90;
	return { start: iso(new Date(e.now.getTime() - days * 86_400_000)), end: iso(e.now) };
}

function link(key: keyof ReturnType<typeof links>): EvidenceLink {
	return links()[key];
}

function links() {
	const m = getMessage();
	return {
		inventory: { label: m.CONTROLS_LINK_INVENTORY, href: "/compliance/ai-inventory" },
		inventoryUnowned: { label: m.CONTROLS_LINK_INVENTORY_UNOWNED, href: "/compliance/ai-inventory?owner=unassigned" },
		inventoryRejected: { label: m.CONTROLS_LINK_INVENTORY_REJECTED, href: "/compliance/ai-inventory?status=rejected" },
		inventoryVendors: { label: m.CONTROLS_LINK_INVENTORY_VENDORS, href: "/compliance/ai-inventory?type=vendor" },
		inventoryKeys: { label: m.CONTROLS_LINK_INVENTORY_KEYS, href: "/compliance/ai-inventory?type=api_key" },
		keyHygiene: { label: m.CONTROLS_LINK_KEY_HYGIENE, href: "/costs?tab=keys" },
		// SHIELD: resource-efficiency — per-entity spend budgets and their overrides.
		budgets: { label: m.CONTROLS_LINK_BUDGETS, href: "/costs?tab=budgets" },
		aiTools: { label: m.CONTROLS_LINK_AI_TOOLS_POLICY, href: POLICY_LINKS.aiTools },
		sensitivePolicy: { label: m.CONTROLS_LINK_SENSITIVE_POLICY, href: POLICY_LINKS.sensitiveData },
		codingPolicy: { label: m.CONTROLS_LINK_CODING_POLICY, href: POLICY_LINKS.codingAgents },
		sequencePolicies: { label: m.CONTROLS_LINK_SEQUENCE_POLICIES, href: policyTabLink(POLICY_TABS.sequence) },
		violations: { label: m.CONTROLS_LINK_VIOLATIONS, href: policyTabLink(POLICY_TABS.violations) },
		dataProtection: { label: m.CONTROLS_LINK_DATA_PROTECTION, href: "/compliance/data-protection" },
		injection: { label: m.CONTROLS_LINK_INJECTION, href: "/compliance/prompt-injection" },
		auditLog: { label: m.CONTROLS_LINK_AUDIT_LOG, href: "/compliance/audit-log" },
		overview: { label: m.CONTROLS_LINK_RETENTION, href: "/compliance" },
		legalHolds: { label: m.CONTROLS_LINK_LEGAL_HOLDS, href: "/compliance/legal-holds" },
		alertRules: { label: m.CONTROLS_LINK_ALERT_RULES, href: "/alerts/rules" },
		alertChannels: { label: m.CONTROLS_LINK_ALERT_CHANNELS, href: "/alerts/channels" },
		evaluations: { label: m.CONTROLS_LINK_EVALUATIONS, href: "/evaluations" },
		evaluationSettings: { label: m.CONTROLS_LINK_EVALUATION_SETTINGS, href: "/evaluations/settings" },
		codingAgents: { label: m.CONTROLS_LINK_CODING_AGENTS, href: "/agents?tab=coding" },
		agentAccess: { label: m.CONTROLS_LINK_AGENT_ACCESS, href: "/agent-access" },
		provenance: { label: m.CONTROLS_LINK_PROVENANCE, href: "/activity-provenance" },
		// SHIELD: developer standards.
		repositories: { label: m.CONTROLS_LINK_REPOSITORIES, href: "/scanner" },
		aiCode: { label: m.CONTROLS_LINK_AI_CODE, href: "/ai-code" },
		// SHIELD: code security.
		codeSecurity: { label: m.CONTROLS_LINK_CODE_SECURITY, href: vulnerabilitiesHref("code") },
		// SHIELD: AI intake.
		aiRequests: { label: m.CONTROLS_LINK_AI_REQUESTS, href: "/compliance/ai-requests" },
		// SHIELD: AI system impact assessments.
		impactAssessments: { label: m.CONTROLS_LINK_IMPACT_ASSESSMENTS, href: "/compliance/impact-assessments" },
		// SHIELD: AI account identity.
		aiAccounts: { label: m.CONTROLS_LINK_AI_ACCOUNTS, href: "/visibility/ai-accounts" },
		// SHIELD: agent data gateway.
		dataDictionary: { label: m.CONTROLS_LINK_DATA_DICTIONARY, href: "/compliance/data-dictionary" },
		// SHIELD: data lineage and the classification catalog.
		dataLineage: { label: m.CONTROLS_LINK_DATA_LINEAGE, href: "/compliance/data-lineage" },
		// SHIELD: dataset registry.
		datasets: { label: m.CONTROLS_LINK_DATASETS, href: "/compliance/datasets" },
		// SHIELD: third-party vendor oversight.
		vendors: { label: m.CONTROLS_LINK_VENDORS, href: "/compliance/vendors" },
		// SHIELD: transports.
		transports: { label: m.CONTROLS_LINK_TRANSPORTS, href: "/compliance/transports" },
		// SHIELD: agent authorization.
		agentAuthorization: { label: m.CONTROLS_LINK_AGENT_AUTHORIZATION, href: "/agent-authorization" },
		// SHIELD: agent identity coverage.
		agentCoverage: { label: m.CONTROLS_LINK_AGENT_COVERAGE, href: "/agent-authorization?view=coverage" },
		// SHIELD: Microsoft 365 Copilot.
		m365Copilot: { label: m.CONTROLS_LINK_M365_COPILOT, href: "/connectors" },
		// SHIELD: agent tests red teaming.
		redTeam: { label: m.CONTROLS_LINK_RED_TEAM, href: "/agent-tests?tab=red-team" },
		// SHIELD: AI risk register.
		riskRegister: { label: m.CONTROLS_LINK_RISK_REGISTER, href: "/compliance/risk-register" },
		// SHIELD: EU AI Act.
		euSystems: { label: m.CONTROLS_LINK_EU_SYSTEMS, href: euTabHref("systems") },
		euIncidents: { label: m.CONTROLS_LINK_EU_INCIDENTS, href: euTabHref("incidents") },
		euLiteracy: { label: m.CONTROLS_LINK_EU_LITERACY, href: euTabHref("literacy") },
		euProfile: { label: m.CONTROLS_LINK_EU_PROFILE, href: euTabHref("profile") },
		dataRetention: { label: m.CONTROLS_LINK_DATA_RETENTION, href: "/settings/data-retention" },
		// SHIELD: log retention — opens the EU AI Act logs preset, which shows its effect before it is applied.
		logRetentionPreset: { label: m.CONTROLS_LINK_LOG_RETENTION_PRESET, href: LOG_RETENTION_PRESET_HREF },
	} satisfies Record<string, EvidenceLink>;
}

type Spec = { id: CheckId; sources: EvidenceSourceId[]; evidence: EvidenceLink[]; period: Period };

function make(spec: Spec, status: CheckStatus, reason: string, counts: Record<string, number> = {}): CheckResult {
	const m = getMessage();
	return {
		id: spec.id,
		title: m.CONTROLS_CHECK_TITLES[spec.id] || spec.id,
		status,
		reason,
		counts,
		period: spec.period,
		sources: spec.sources,
		evidence: spec.evidence,
	};
}

const unavailable = (spec: Spec) => make(spec, "no_evidence", getMessage().CONTROLS_REASON_UNAVAILABLE);

/**
 * Outcomes that stopped the event, warnings, and what went through. A warning
 * the policy chose is not by itself a gap; going ahead after one (sent
 * anyway), or a block the channel could not enforce, is.
 */
function tally(counts: (FeedCounts | undefined)[]) {
	let total = 0;
	let stopped = 0;
	let warned = 0;
	let through = 0;
	for (const c of counts) {
		if (!c) continue;
		total += c.total - c.allowed;
		stopped += c.blocked + c.masked;
		warned += c.warned;
		through += c.sentAnyway + c.notEnforceable;
	}
	return { total, stopped, warned, through };
}

const modeOn = (mode: string | undefined) => !!mode && mode !== "off";

/**
 * Whether a channel was in use in the period: a browser extension or an AI
 * proxy checked in, or, for coding agents, a computer with the collector
 * checked in or coding-agent sessions were recorded. Unknown when the device
 * list could not be read.
 */
export function channelUse(e: ControlEvidence, channel: EnforcementChannel): "used" | "unused" | "unknown" {
	if (channel === "coding_agents" && (e.codingAgents?.sessions ?? 0) > 0) return "used";
	if (!e.devices) return "unknown";
	const seen = channel === "browser" ? e.devices.browser : channel === "proxy" ? e.devices.proxy : e.devices.machine;
	return seen > 0 ? "used" : "unused";
}

// ---------------------------------------------------------------- repository posture

/** SHIELD: developer standards — one repository against one check. */
export type RepoVerdict = "pass" | "fail" | "unknown";
type RepoCheckId = Extract<EvidenceCheckId, `repo.${string}`>;

const DAY = 86_400_000;

/** Whether each connected repository meets a check, from its posture. */
export const REPO_VERDICTS: Record<RepoCheckId, (p: RepoPosture, now: Date) => RepoVerdict> = {
	"repo.branch_protection": (p) => {
		if (!p.protection) return "unknown";
		if (!p.protection.protected || p.protection.forcePushBlocked === false || p.protection.deletionBlocked === false) return "fail";
		return "pass";
	},
	"repo.required_reviews": (p) => {
		if (p.protection?.protected === false) return "fail";
		const approvals = p.protection?.requiredApprovals;
		if (approvals === null || approvals === undefined) return "unknown";
		return approvals >= CONTROL_TARGETS.requiredApprovalsMin ? "pass" : "fail";
	},
	"repo.codeowners": (p) => (!p.codeowners ? "unknown" : p.codeowners.present && !p.codeowners.errors ? "pass" : "fail"),
	"repo.secret_scanning": (p) => (!p.secretScanning ? "unknown" : p.secretScanning.enabled ? "pass" : "fail"),
	"repo.dependency_alerts": (p) => (!p.dependencyAlerts ? "unknown" : p.dependencyAlerts.enabled ? "pass" : "fail"),
	"repo.code_scanning": (p, now) => {
		if (!p.codeScanning) return "unknown";
		const at = p.codeScanning.lastAnalysisAt ? Date.parse(p.codeScanning.lastAnalysisAt) : NaN;
		return Number.isFinite(at) && now.getTime() - at <= CONTROL_TARGETS.codeScanningMaxAgeDays * DAY ? "pass" : "fail";
	},
};

/** Numbers beyond pass and fail that an auditor asks about, summed over the repositories read. */
const REPO_EXTRA_COUNTS: Partial<Record<RepoCheckId, (postures: RepoPosture[]) => Record<string, number>>> = {
	"repo.required_reviews": (ps) => ({
		codeOwnerReviews: ps.filter((p) => p.protection?.codeOwnerReviews === true).length,
		staleReviewsDismissed: ps.filter((p) => p.protection?.dismissStaleReviews === true).length,
		targetApprovals: CONTROL_TARGETS.requiredApprovalsMin,
	}),
	"repo.branch_protection": (ps) => ({ requiredStatusChecks: ps.filter((p) => (p.protection?.requiredStatusChecks ?? 0) > 0).length }),
	"repo.secret_scanning": (ps) => ({ pushProtection: ps.filter((p) => p.secretScanning?.pushProtection === true).length }),
	"repo.dependency_alerts": (ps) => ({
		securityUpdates: ps.filter((p) => p.dependencyAlerts?.securityUpdates === true).length,
		openCriticalHigh: ps.reduce((n, p) => n + (p.dependencyAlerts?.openCriticalHigh ?? 0), 0),
	}),
	"repo.code_scanning": (ps) => ({ tools: new Set(ps.flatMap((p) => p.codeScanning?.tools ?? [])).size, targetDays: CONTROL_TARGETS.codeScanningMaxAgeDays }),
};

const repoName = (key: string) => key.replace(/^github\.com\//i, "");
const nameList = (keys: string[]) => {
	const m = getMessage();
	const shownKeys = keys.slice(0, 3).map(repoName).join(", ");
	return keys.length > 3 ? m.CONTROLS_REPO_AND_MORE(shownKeys, keys.length - 3) : shownKeys;
};

// ---------------------------------------------------------------- SHIELD: code security helpers

const NO_CODE_SCANS: CodeScanEvidence = { targets: 0, current: 0, stale: [], aiComponents: 0, openSevere: 0, overdue: 0, triageDays: 30, maxAgeDays: 30 };

/** Up to three targets, then how many more. */
const codeNames = (names: string[]) => {
	const m = getMessage();
	const shown = names.slice(0, 3).join(", ");
	return names.length > 3 ? m.CONTROLS_REPO_AND_MORE(shown, names.length - 3) : shown;
};

/**
 * One check over every connected repository. A repository that fails is a
 * gap; one whose posture could not be read, or was not read recently, is no
 * evidence; archived repositories are left out. Met only when every current
 * repository was read and passes.
 */
export function repoCheck(e: ControlEvidence, id: RepoCheckId): CheckResult {
	const m = getMessage();
	const spec: Spec = { id, sources: ["repo_posture"], evidence: [link("repositories"), link("aiCode")], period: windowOf(e) };
	if (!e.repoPosture) return unavailable(spec);
	const maxAge = CONTROL_TARGETS.repoPostureMaxAgeDays * DAY;
	const all = e.repoPosture.repositories.filter((r) => !r.posture?.archived);
	const archived = e.repoPosture.repositories.length - all.length;
	const current = all.filter((r) => r.ok && r.posture && r.readAt && e.now.getTime() - Date.parse(r.readAt) <= maxAge);
	const notCurrent = all.filter((r) => !current.includes(r)).map((r) => r.repoKey);
	const verdicts = current.map((r) => ({ key: r.repoKey, verdict: REPO_VERDICTS[id](r.posture!, e.now) }));
	const failing = verdicts.filter((v) => v.verdict === "fail").map((v) => v.key);
	const unknown = verdicts.filter((v) => v.verdict === "unknown").map((v) => v.key);
	const passing = verdicts.length - failing.length - unknown.length;
	const counts: Record<string, number> = {
		repositories: all.length,
		passing,
		failing: failing.length,
		unreadable: unknown.length,
		notCurrent: notCurrent.length,
		archived,
		...(REPO_EXTRA_COUNTS[id]?.(current.map((r) => r.posture!)) ?? {}),
	};
	if (!all.length) return make(spec, "no_evidence", m.CONTROLS_REASON_REPO_NONE, counts);
	const notes = [
		unknown.length ? m.CONTROLS_REASON_REPO_UNREADABLE(nameList(unknown), unknown.length) : "",
		notCurrent.length ? m.CONTROLS_REASON_REPO_NOT_CURRENT(nameList(notCurrent), notCurrent.length, CONTROL_TARGETS.repoPostureMaxAgeDays) : "",
	].filter(Boolean);
	if (failing.length) return make(spec, "gap", [m.CONTROLS_REASON_REPO_FAIL[id](nameList(failing), failing.length, all.length, CONTROL_TARGETS.codeScanningMaxAgeDays), ...notes].join(" "), counts);
	if (notes.length) return make(spec, "no_evidence", notes.join(" "), counts);
	return make(spec, "met", m.CONTROLS_REASON_REPO_PASS[id](all.length, CONTROL_TARGETS.codeScanningMaxAgeDays), counts);
}

// ---------------------------------------------------------------- SHIELD: EU AI Act helpers

/** Up to three system names, then how many more. */
function euNames(systems: Pick<EuSystem, "assetName" | "assetKey">[]): string {
	const m = getMessage();
	const names = systems.map((s) => s.assetName || s.assetKey);
	const shownNames = names.slice(0, 3).join(", ");
	return names.length > 3 ? m.CONTROLS_REPO_AND_MORE(shownNames, names.length - 3) : shownNames;
}

/** What Shield360 observed that speaks to a system's Annex IV items (eu-ai-act/tech-doc.ts). */
export function techDocContext(e: ControlEvidence, system: Pick<EuSystem, "assetKey">): TechDocContext {
	const assessment = e.euAiAct?.assessments[system.assetKey];
	return {
		oversightAssessed: !!assessment?.oversight,
		riskAssessed: !!assessment,
		evaluationsRunning: (e.evaluations?.byType ?? []).some((t) => t.runs > 0),
		redTeamed: (e.agentTests?.redTeamed ?? 0) > 0,
		injectionOn: modeOn(e.enforcement?.injectionMode) || modeOn(e.enforcement?.gatewayInjectionMode),
		// SHIELD: dataset registry — Annex IV 2(d), the data requirements.
		dataDocumented: dataDocumented(e.datasets ?? [], system.assetKey),
	};
}

// ---------------------------------------------------------------- the checks

type Check = (e: ControlEvidence) => CheckResult;

export const CHECKS: Record<EvidenceCheckId, Check> = {
	/**
	 * SHIELD: AI intake. Not applicable while nobody has asked for anything
	 * through intake, so an environment that does not use it is not marked
	 * down; a gap while any request has waited past the review target.
	 */
	/**
	 * SHIELD: AI account identity. Not applicable until a collector has read
	 * which account an AI tool is signed in to. A personal or another
	 * organisation's account in use is a gap: that work happens outside the
	 * company's contract and controls (ISO/IEC 42001 A.9.2, A.10.3).
	 */
	"accounts.company_only": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "accounts.company_only", sources: ["ai_accounts"], evidence: [link("aiAccounts")], period: windowOf(e) };
		if (e.aiAccounts === null) return unavailable(spec);
		const a = e.aiAccounts ?? { total: 0, company: 0, personal: 0, otherOrg: 0, unknown: 0, riskPeople: 0 };
		const counts = { readings: a.total, company: a.company, personal: a.personal, otherOrg: a.otherOrg, unknown: a.unknown, people: a.riskPeople };
		if (!a.total) return make(spec, "not_applicable", m.CONTROLS_REASON_AI_ACCOUNTS_NONE, counts);
		if (a.personal + a.otherOrg > 0) return make(spec, "gap", m.CONTROLS_REASON_AI_ACCOUNTS_GAP(a.personal + a.otherOrg, a.riskPeople), counts);
		return make(spec, "met", m.CONTROLS_REASON_AI_ACCOUNTS_MET(a.company, a.unknown), counts);
	},
	/**
	 * SHIELD: agent data gateway. Not applicable until a table is in the data
	 * dictionary. A gap while any column's data class is unconfirmed: data
	 * would reach agents under a class nobody has decided (ISO/IEC 42001
	 * A.7.2, A.7.5). Met when every column is classified; the governed reads
	 * recorded in the period are the evidence that access is controlled.
	 */
	"data.governed_access": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "data.governed_access", sources: ["data_gateway"], evidence: [link("dataDictionary")], period: windowOf(e) };
		if (e.dataGateway === null) return unavailable(spec);
		const d = e.dataGateway ?? { tables: 0, columns: 0, unconfirmed: 0, authorizations: 0, accesses: 0, denied: 0 };
		const counts = { tables: d.tables, columns: d.columns, unconfirmed: d.unconfirmed, authorizations: d.authorizations, reads: d.accesses, denied: d.denied };
		if (!d.tables) return make(spec, "not_applicable", m.CONTROLS_REASON_DATA_GATEWAY_NONE, counts);
		if (d.unconfirmed > 0) return make(spec, "gap", m.CONTROLS_REASON_DATA_GATEWAY_GAP(d.unconfirmed), counts);
		return make(spec, "met", m.CONTROLS_REASON_DATA_GATEWAY_MET(d.tables, d.columns, d.accesses, d.denied), counts);
	},
	/**
	 * SHIELD: data lineage. Not applicable while no data flow was traced in the
	 * period. A gap while any classification more sensitive than internal was
	 * seen flowing with no owner in the classification catalog: nobody is
	 * accountable for where it goes (ISO/IEC 42001 A.7.2, A.7.5; EU AI Act
	 * Art. 10; NIST AI RMF MEASURE-2.10). Met otherwise. Lineage covers
	 * only the paths Shield360 observes; the reason says so through the counts.
	 */
	"data.lineage": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "data.lineage", sources: ["data_lineage"], evidence: [link("dataLineage")], period: windowOf(e) };
		if (e.dataLineage === null) return unavailable(spec);
		const d = e.dataLineage ?? { flows: 0, classifications: 0, unowned: [], blocked: 0, masked: 0 };
		const counts = { flows: d.flows, classifications: d.classifications, unowned: d.unowned.length, blocked: d.blocked, masked: d.masked };
		if (!d.flows) return make(spec, "not_applicable", m.CONTROLS_REASON_DATA_LINEAGE_NONE, counts);
		if (d.unowned.length) return make(spec, "gap", m.CONTROLS_REASON_DATA_LINEAGE_GAP(d.unowned.length, d.unowned.slice(0, 10).join(", ")), counts);
		return make(spec, "met", m.CONTROLS_REASON_DATA_LINEAGE_MET(d.flows, d.classifications, d.blocked, d.masked), counts);
	},
	/**
	 * SHIELD: dataset registry. The datasets that train, fine-tune, evaluate or
	 * ground an in-scope AI system — an application or agent in use, a tool
	 * rated high risk (impact/scope.ts), or a system classified high-risk under
	 * the EU AI Act — each have an active owner, provenance, a license, a legal
	 * basis, data classes, an Art. 10(2)–(3) quality and bias examination and a
	 * second person's approval (EU AI Act Art. 10, Annex IV 2(d); ISO/IEC 42001
	 * A.7.2–A.7.6; NIST AI RMF MAP-2.3, MAP-4.1, MAP-4.2, MEASURE-2.1). Not
	 * applicable while no registered dataset feeds an in-scope system. The gap
	 * names each dataset and what it lacks. Covers what people registered:
	 * Shield360 does not see training data it is not told about.
	 */
	"datasets.governed": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "datasets.governed", sources: ["datasets", "inventory"], evidence: [link("datasets")], period: inventoryPeriod(e) };
		if (e.datasets === null || !e.inventory) return unavailable(spec);
		const scope = new Set([...(e.inventory.impactScope ?? []), ...(e.euAiAct?.systems ?? []).filter((s) => s.riskClass === "high_risk").map((s) => s.assetKey)]);
		const live = (e.datasets ?? []).filter((d) => d.status !== "retired");
		const inScope = live.filter((d) => d.systemKeys.some((k) => scope.has(k)));
		const gaps = inScope
			.map((d) => ({ name: d.name, missing: [...d.missing, ...(d.status === "approved" ? [] : ["approval"])] }))
			.filter((g) => g.missing.length);
		const systems = new Set(inScope.flatMap((d) => d.systemKeys.filter((k) => scope.has(k)))).size;
		const counts = { datasets: live.length, inScope: inScope.length, governed: inScope.length - gaps.length, gaps: gaps.length, systems };
		if (!inScope.length) return make(spec, "not_applicable", m.CONTROLS_REASON_DATASETS_NONE(live.length), counts);
		if (gaps.length) {
			const detail = gaps
				.slice(0, 10)
				.map((g) => `${g.name} (${g.missing.map((i) => m.DATASET_MISSING_LABELS[i] ?? i).join(", ")})`)
				.join("; ");
			return make(spec, "gap", m.CONTROLS_REASON_DATASETS_GAP(gaps.length, inScope.length, detail), counts);
		}
		return make(spec, "met", m.CONTROLS_REASON_DATASETS_MET(inScope.length, systems), counts);
	},
	/**
	 * SHIELD: agent authorization. Not applicable while no agent holds a live
	 * token. A gap while any live agent holds access with no owner and purpose
	 * recorded, or any enrolled agent's access review is past due (ISO/IEC
	 * 42001 A.3.2, A.9.2; EU AI Act Art. 14, 26). Met otherwise; the period's
	 * reviews and denied requests are the evidence that access is controlled.
	 * The met reason says what is enforced and what is not: tool and data
	 * access at the gateways; models and spend at the AI proxy for agents that
	 * send their token, or where a proxy asks the check API; destinations are
	 * advisory. The evidence never claims enforcement Shield360 does not perform.
	 * SHIELD: inbound agents — the period's inbound decisions (other
	 * organisations' agents checked at this environment's own APIs with an
	 * agent passport) are counted too: the control is applicable once an
	 * inbound decision has been recorded, even with no agents of one's own.
	 */
	"agents.authorized": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "agents.authorized", sources: ["agent_authorization"], evidence: [link("agentAuthorization")], period: windowOf(e) };
		if (e.agentAuthorization === null) return unavailable(spec);
		const a = e.agentAuthorization ?? { agents: 0, enrolled: 0, unenrolled: 0, overdueReviews: 0, reviews: 0, decisions: { allow: 0, deny: 0, needsApproval: 0 } };
		const inbound = a.inbound ?? { decisions: 0, denied: 0, blocked: 0, operators: 0 };
		const counts = {
			agents: a.agents,
			enrolled: a.enrolled,
			unenrolled: a.unenrolled,
			overdueReviews: a.overdueReviews,
			reviews: a.reviews,
			denied: a.decisions.deny + a.decisions.needsApproval,
			// SHIELD: inbound agents — applicable once an inbound decision has been recorded.
			inboundDecisions: inbound.decisions,
			inboundDenied: inbound.denied,
			inboundOperators: inbound.operators,
		};
		const inboundNote = inbound.decisions ? ` ${m.CONTROLS_REASON_AGENTS_INBOUND(inbound.decisions, inbound.denied, inbound.operators)}` : "";
		if (!a.agents && !inbound.decisions) return make(spec, "not_applicable", m.CONTROLS_REASON_AGENTS_NONE, counts);
		if (a.unenrolled > 0 || a.overdueReviews > 0) return make(spec, "gap", m.CONTROLS_REASON_AGENTS_GAP(a.unenrolled, a.overdueReviews), counts);
		if (!a.agents) return make(spec, "met", m.CONTROLS_REASON_AGENTS_INBOUND_ONLY(inbound.decisions, inbound.denied, inbound.operators), counts);
		return make(spec, "met", `${m.CONTROLS_REASON_AGENTS_MET(a.agents, a.reviews, counts.denied)}${inboundNote}`, counts);
	},
	/**
	 * SHIELD: agent identity coverage. Every AI agent the environment runs —
	 * gateway agents and those seen in the inventory (coding agents, agents
	 * sending traces, Microsoft 365 Copilot) — has a person accountable for
	 * it who is still an active member (ISO/IEC 42001 A.3.2; NIST AI RMF
	 * GOVERN 1.6, 2.1; EU AI Act Art. 26; OWASP ASI03, ASI10). A gap names the
	 * agents with no owner or whose owner left. Not applicable when no agent
	 * is seen; no evidence when only gateway agents could be checked.
	 */
	"agents.owned": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "agents.owned", sources: ["agent_authorization", "inventory"], evidence: [link("agentCoverage"), link("agentAuthorization")], period: windowOf(e) };
		if (e.agentOwnership === null) return unavailable(spec);
		const o = e.agentOwnership ?? { agents: 0, owned: 0, ownerless: 0, orphaned: 0, unlinked: 0, inventoryRead: true, gaps: [] };
		const counts = { agents: o.agents, owned: o.owned, ownerless: o.ownerless, orphaned: o.orphaned, unlinked: o.unlinked };
		if (o.ownerless + o.orphaned > 0) return make(spec, "gap", m.CONTROLS_REASON_AGENTS_OWNED_GAP(o.ownerless, o.orphaned, o.gaps.map((g) => g.name)), counts);
		if (!o.inventoryRead) return make(spec, "no_evidence", m.CONTROLS_REASON_AGENTS_OWNED_PARTIAL(o.agents), counts);
		if (!o.agents) return make(spec, "not_applicable", m.CONTROLS_REASON_AGENTS_OWNED_NONE, counts);
		return make(spec, "met", m.CONTROLS_REASON_AGENTS_OWNED_MET(o.agents, o.unlinked), counts);
	},
	// SHIELD: transports — releases between environments are approved by a second person, in time.
	"transports.controlled": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "transports.controlled", sources: ["transports"], evidence: [link("transports"), link("auditLog")], period: windowOf(e) };
		if (e.transports === null) return unavailable(spec);
		const t = e.transports ?? { total: 0, released: 0, rolledBack: 0, waiting: 0, overdue: 0, unapprovedReleases: 0, reviewTargetDays: 0 };
		const counts = { transports: t.total, released: t.released, rolledBack: t.rolledBack, waiting: t.waiting, overdue: t.overdue, unapproved: t.unapprovedReleases };
		if (!t.total) return make(spec, "not_applicable", m.CONTROLS_REASON_TRANSPORTS_NONE, counts);
		if (t.unapprovedReleases > 0) return make(spec, "gap", m.CONTROLS_REASON_TRANSPORTS_UNAPPROVED(t.unapprovedReleases), counts);
		if (t.overdue > 0) return make(spec, "gap", m.CONTROLS_REASON_TRANSPORTS_OVERDUE(t.overdue, t.reviewTargetDays), counts);
		return make(spec, "met", m.CONTROLS_REASON_TRANSPORTS_MET(t.total, t.released, t.rolledBack, t.waiting), counts);
	},
	/**
	 * SHIELD: Microsoft 365 Copilot. Not applicable until a Microsoft 365
	 * Copilot connector is connected. A gap while Copilot is licensed but no
	 * connector reads its interactions (audit log or interaction history), or
	 * while the one that does last failed: Copilot use then goes unrecorded
	 * (ISO/IEC 42001 A.6.2.8). Met when interactions are being recorded.
	 */
	"copilot.interactions_recorded": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "copilot.interactions_recorded", sources: ["m365_copilot"], evidence: [link("m365Copilot"), link("inventory")], period: windowOf(e) };
		if (e.m365Copilot === null) return unavailable(spec);
		const c = e.m365Copilot ?? { connectors: 0, auditOn: 0, failing: 0, licensed: 0, interactions: 0, labelled: 0 };
		const counts = { connectors: c.connectors, recording: c.auditOn, failing: c.failing, licensed: c.licensed, interactions: c.interactions, labelled: c.labelled };
		if (!c.connectors) return make(spec, "not_applicable", m.CONTROLS_REASON_M365_COPILOT_NONE, counts);
		if (!c.auditOn) return make(spec, "gap", m.CONTROLS_REASON_M365_COPILOT_NOT_RECORDED(c.licensed), counts);
		if (c.failing > 0) return make(spec, "gap", m.CONTROLS_REASON_M365_COPILOT_FAILING(c.failing), counts);
		return make(spec, "met", m.CONTROLS_REASON_M365_COPILOT_MET(c.interactions, c.labelled), counts);
	},
	/**
	 * SHIELD: agent tests red teaming. Not applicable until the environment
	 * defines a target (an agent, endpoint or prompt under test). A gap while
	 * any target has no red-team run with recorded results in the last
	 * `redTeamMaxAgeDays`, or while the latest red-team run of any of its
	 * suites fails a critical-severity test (ISO/IEC 42001 A.6.2.4; EU AI Act
	 * Art. 15; NIST AI RMF MEASURE-2.7; OWASP ASI01). Met otherwise. The reason
	 * says which kinds of attack the targets faced — templated strategies,
	 * attacks generated by the organization's evaluation model, multi-turn
	 * conversations — so the evidence never claims coverage that was not run.
	 */
	"agent_tests.red_teamed": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "agent_tests.red_teamed", sources: ["agent_tests"], evidence: [link("redTeam")], period: windowOf(e) };
		if (e.agentTests === null) return unavailable(spec);
		const r = e.agentTests ?? { targets: 0, redTeamed: 0, missing: 0, criticalFailing: 0, criticalFailures: 0, runs: 0, maxAgeDays: CONTROL_TARGETS.redTeamMaxAgeDays };
		const coverage = r.coverage;
		const counts = {
			targets: r.targets,
			redTeamed: r.redTeamed,
			missing: r.missing,
			criticalFailing: r.criticalFailing,
			criticalFailures: r.criticalFailures,
			runs: r.runs,
			maxAgeDays: r.maxAgeDays,
			...(coverage ? { templatedTargets: coverage.templated, generatedTargets: coverage.generated, multiTurnTargets: coverage.multiTurn } : {}),
		};
		const kinds = coverage ? ` ${m.CONTROLS_REASON_RED_TEAM_COVERAGE(r.targets, coverage)}` : "";
		if (!r.targets) return make(spec, "not_applicable", m.CONTROLS_REASON_RED_TEAM_NONE, counts);
		if (r.missing > 0 || r.criticalFailing > 0) return make(spec, "gap", `${m.CONTROLS_REASON_RED_TEAM_GAP(r.missing, r.targets, r.maxAgeDays, r.criticalFailing, r.criticalFailures)}${kinds}`, counts);
		return make(spec, "met", `${m.CONTROLS_REASON_RED_TEAM_MET(r.targets, r.runs, r.maxAgeDays)}${kinds}`, counts);
	},
	/**
	 * SHIELD: AI risk register (NIST AI RMF GOVERN 1.4, 1.5, 4.2; MAP 5.1;
	 * MEASURE 3.1; MANAGE 1.2–1.4, 2.3). No evidence while the register is
	 * empty: nothing shows risks are being tracked. A gap while any live risk
	 * has no owner or is past its review date, any live high or critical risk
	 * has no treatment chosen, or any acceptance has lapsed. Met otherwise.
	 */
	"risks.managed": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "risks.managed", sources: ["risk_register"], evidence: [link("riskRegister")], period: windowOf(e) };
		if (e.riskRegister === null) return unavailable(spec);
		const r = e.riskRegister ?? { total: 0, live: 0, unowned: 0, overdueReview: 0, untreatedHigh: 0, acceptanceLapsed: 0 };
		const counts = { risks: r.total, live: r.live, unowned: r.unowned, overdueReview: r.overdueReview, untreatedHigh: r.untreatedHigh, acceptanceLapsed: r.acceptanceLapsed };
		if (!r.total) return make(spec, "no_evidence", m.CONTROLS_REASON_RISKS_NONE, counts);
		if (r.unowned || r.overdueReview || r.untreatedHigh || r.acceptanceLapsed) {
			return make(spec, "gap", m.CONTROLS_REASON_RISKS_GAP(r.unowned, r.overdueReview, r.untreatedHigh, r.acceptanceLapsed), counts);
		}
		return make(spec, "met", m.CONTROLS_REASON_RISKS_MET(r.total, r.live), counts);
	},
	/**
	 * SHIELD: bias evaluations (NIST AI RMF MEASURE 2.11). Met when a bias
	 * evaluation ran on the environment's AI output in the period; a gap when
	 * evaluations are not configured; no evidence when they are but no bias
	 * evaluation ran. It shows bias is measured, not that the results are fair.
	 */
	"evaluations.bias": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "evaluations.bias", sources: ["evaluations"], evidence: [link("evaluations"), link("evaluationSettings")], period: windowOf(e) };
		if (!e.evaluations) return unavailable(spec);
		const bias = e.evaluations.byType.filter((t) => t.evaluation.trim().toLowerCase() === "bias");
		const runs = bias.reduce((n, t) => n + t.runs, 0);
		const flagged = bias.reduce((n, t) => n + t.flagged, 0);
		const counts = { runs, flagged };
		if (runs) return make(spec, "met", m.CONTROLS_REASON_BIAS_MET(runs, flagged), counts);
		if (!e.evaluations.configured) return make(spec, "gap", m.CONTROLS_REASON_EVALUATIONS_OFF, counts);
		return make(spec, "no_evidence", m.CONTROLS_REASON_BIAS_NONE, counts);
	},
	/**
	 * SHIELD: SI RMF 2.0 MEASURE-2.12 (resource-efficiency) — the environment
	 * measures SI resource use against spend budgets. Met when at least one
	 * enabled budget exists (spend is tracked against a limit); the reason
	 * notes how many enforce (warn/throttle/block) and how many scope to a
	 * single entity. A gap means no budget is configured, so resource use is
	 * not measured against any limit.
	 */
	"cost.budgeted": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "cost.budgeted", sources: ["budgets"], evidence: [link("budgets")], period: windowOf(e) };
		if (!e.budgets) return unavailable(spec);
		const { total, enforcing, perEntity, scopes } = e.budgets;
		const counts = { total, enforcing, perEntity, scopes };
		if (!total) return make(spec, "gap", m.CONTROLS_REASON_BUDGETS_NONE, counts);
		return make(spec, "met", m.CONTROLS_REASON_BUDGETS_MET(total, enforcing, perEntity), counts);
	},
	/**
	 * SHIELD: SI RMF 2.0 MEASURE-3.3 (feedback, appeal and override) — overrides
	 * of enforced spend controls are an appeal-and-decision flow that is
	 * recorded: a requester asks for a lift, and it is approved, denied or
	 * cancelled, each with who and when. Met when the window has at least one
	 * override request (the mechanism is in use and tracked); the reason notes
	 * how many were decided. With budgets but no override activity in the
	 * window, there is no evidence to show; with no budgets there is no enforced
	 * control to override.
	 */
	"override.tracked": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "override.tracked", sources: ["budgets"], evidence: [link("budgets")], period: windowOf(e) };
		if (!e.budgets) return unavailable(spec);
		const { total, overrideRequests, overrideDecisions } = e.budgets;
		const counts = { total, overrideRequests, overrideDecisions };
		if (!total) return make(spec, "no_evidence", m.CONTROLS_REASON_OVERRIDE_NO_CONTROLS, counts);
		if (overrideRequests) return make(spec, "met", m.CONTROLS_REASON_OVERRIDE_MET(overrideRequests, overrideDecisions), counts);
		return make(spec, "no_evidence", m.CONTROLS_REASON_OVERRIDE_NONE, counts);
	},
	/**
	 * SHIELD: EU AI Act Art. 19(1) and 26(6) — automatically generated logs
	 * are kept at least six months. Read from the tables' own TTLs, the shorter
	 * of the traces and the log events (the log retention setting changes them;
	 * so can an operator); the audit log and activity provenance are kept
	 * longer. A gap names how long logs are kept and links to the EU AI Act
	 * logs preset.
	 */
	"logs.retained_six_months": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "logs.retained_six_months", sources: ["retention"], evidence: [link("dataRetention"), link("overview")], period: windowOf(e) };
		if (!e.retention) return unavailable(spec);
		const days = e.retention.traceRetentionDays;
		const min = CONTROL_TARGETS.logRetentionMinDays;
		if (days === undefined) return make(spec, "no_evidence", m.CONTROLS_REASON_LOG_RETENTION_UNKNOWN, { minDays: min });
		const counts = { traceRetentionDays: days ?? -1, minDays: min };
		if (days !== null && days < min) return make({ ...spec, evidence: [link("logRetentionPreset"), ...spec.evidence] }, "gap", m.CONTROLS_REASON_LOG_RETENTION_GAP(days, min), counts);
		return make(spec, "met", m.CONTROLS_REASON_LOG_RETENTION_MET(days, min), counts);
	},
	/** SHIELD: EU AI Act Art. 4 — members with a current AI literacy record, against the target share. */
	"eu.literacy": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "eu.literacy", sources: ["eu_ai_act"], evidence: [link("euLiteracy")], period: windowOf(e) };
		if (!e.euAiAct) return unavailable(spec);
		const { members, covered, percent, targetPercent } = e.euAiAct.literacy;
		const counts = { members, covered, percent, targetPercent };
		if (!members) return make(spec, "no_evidence", m.EU_REASON_LITERACY_NO_MEMBERS, counts);
		const status = meetsTarget(covered, members, targetPercent) ? "met" : "gap";
		return make(spec, status, m.EU_REASON_LITERACY(covered, members, percent, targetPercent), counts);
	},
	/**
	 * SHIELD: EU AI Act Art. 5 — no system classified as prohibited is in use,
	 * no AI request flagged by the Art. 5 screening was approved, and the
	 * period's requests were screened.
	 */
	"eu.prohibited_screening": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "eu.prohibited_screening", sources: ["eu_ai_act", "intake"], evidence: [link("aiRequests"), link("euSystems")], period: windowOf(e) };
		if (!e.euAiAct) return unavailable(spec);
		const { screening, systems } = e.euAiAct;
		const prohibited = systems.filter((s) => s.riskClass === "prohibited" && s.inInventory);
		const classified = systems.filter((s) => s.riskClass !== "unclassified").length;
		const counts = { requests: screening.windowRequests, screened: screening.windowScreened, flagged: screening.flagged, flaggedApproved: screening.flaggedApproved, prohibitedInUse: prohibited.length, classified };
		if (prohibited.length || screening.flaggedApproved) return make(spec, "gap", m.EU_REASON_SCREENING_GAP(euNames(prohibited), prohibited.length, screening.flaggedApproved), counts);
		if (screening.windowScreened < screening.windowRequests) return make(spec, "no_evidence", m.EU_REASON_SCREENING_UNSCREENED(screening.windowRequests - screening.windowScreened), counts);
		if (!screening.windowRequests && !classified) return make(spec, "no_evidence", m.EU_REASON_SCREENING_NONE, counts);
		return make(spec, "met", m.EU_REASON_SCREENING_MET(screening.windowScreened, classified, screening.flagged), counts);
	},
	/** SHIELD: EU AI Act Art. 6 — every AI system in scope is classified. */
	"eu.classified": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "eu.classified", sources: ["eu_ai_act", "inventory"], evidence: [link("euSystems")], period: windowOf(e) };
		if (!e.euAiAct) return unavailable(spec);
		const systems = e.euAiAct.systems;
		const unclassified = systems.filter((s) => s.riskClass === "unclassified");
		const counts = { systems: systems.length, classified: systems.length - unclassified.length, highRisk: systems.filter((s) => s.riskClass === "high_risk").length };
		if (!systems.length) return make(spec, "no_evidence", m.EU_REASON_CLASSIFIED_NONE, counts);
		if (unclassified.length) return make(spec, "gap", m.EU_REASON_CLASSIFIED_GAP(euNames(unclassified), unclassified.length, systems.length), counts);
		return make(spec, "met", m.EU_REASON_CLASSIFIED_MET(systems.length, counts.highRisk), counts);
	},
	/** SHIELD: EU AI Act Art. 11, Annex IV — each high-risk system provided has every item observed or referenced. */
	"eu.tech_docs": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "eu.tech_docs", sources: ["eu_ai_act", "impact_assessments", "evaluations"], evidence: [link("euSystems"), link("impactAssessments")], period: windowOf(e) };
		if (!e.euAiAct) return unavailable(spec);
		const eu = e.euAiAct;
		const systems = eu.systems.filter(providedHighRisk);
		const incomplete = systems.map((s) => ({ s, missing: missingItems(annexIvRows(s, techDocContext(e, s))) })).filter((x) => x.missing.length);
		const counts = { systems: systems.length, complete: systems.length - incomplete.length, missingItems: incomplete.reduce((n, x) => n + x.missing.length, 0) };
		if (!systems.length) return make(spec, "not_applicable", m.EU_REASON_TECH_DOCS_NONE, counts);
		if (incomplete.length) return make(spec, "gap", m.EU_REASON_TECH_DOCS_GAP(euNames(incomplete.map((x) => x.s)), incomplete.length, counts.missingItems), counts);
		return make(spec, "met", m.EU_REASON_TECH_DOCS_MET(systems.length), counts);
	},
	/** SHIELD: EU AI Act Art. 27 — each system that needs one has a current, complete fundamental rights impact assessment. */
	"eu.fria": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "eu.fria", sources: ["eu_ai_act", "impact_assessments"], evidence: [link("impactAssessments"), link("euSystems")], period: windowOf(e) };
		if (!e.euAiAct) return unavailable(spec);
		const eu = e.euAiAct;
		if (!eu.profile.configured) return make(spec, "no_evidence", m.EU_REASON_NO_PROFILE);
		const required = eu.systems.filter((s) => friaRequired(eu.profile, s));
		const lacking = required.filter((s) => (eu.assessments[s.assetKey]?.friaMissing ?? ["assessment"]).length > 0);
		const counts = { required: required.length, complete: required.length - lacking.length };
		if (!required.length) return make(spec, "not_applicable", m.EU_REASON_FRIA_NONE, counts);
		if (lacking.length) return make(spec, "gap", m.EU_REASON_FRIA_GAP(euNames(lacking), lacking.length), counts);
		return make(spec, "met", m.EU_REASON_FRIA_MET(required.length), counts);
	},
	/** SHIELD: EU AI Act Art. 49 — each system that must be registered has its EU database id recorded. */
	"eu.registration": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "eu.registration", sources: ["eu_ai_act"], evidence: [link("euSystems")], period: windowOf(e) };
		if (!e.euAiAct) return unavailable(spec);
		const eu = e.euAiAct;
		if (!eu.profile.configured) return make(spec, "no_evidence", m.EU_REASON_NO_PROFILE);
		const required = eu.systems.filter((s) => registrationRequired(eu.profile, s));
		const missing = required.filter((s) => !s.euDatabaseId.trim());
		const counts = { required: required.length, registered: required.length - missing.length };
		if (!required.length) return make(spec, "not_applicable", m.EU_REASON_REGISTRATION_NONE, counts);
		if (missing.length) return make(spec, "gap", m.EU_REASON_REGISTRATION_GAP(euNames(missing), missing.length), counts);
		return make(spec, "met", m.EU_REASON_REGISTRATION_MET(required.length), counts);
	},
	/** SHIELD: EU AI Act Art. 50 — every transparency trigger set on a system has its measure ticked. */
	"eu.transparency": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "eu.transparency", sources: ["eu_ai_act"], evidence: [link("euSystems")], period: windowOf(e) };
		if (!e.euAiAct) return unavailable(spec);
		const systems = e.euAiAct.systems;
		const triggered = systems.filter(transparencyTriggered);
		const missing = triggered.filter((s) => TRANSPARENCY_ITEMS.some((i) => s.transparency[i.trigger] === true && s.transparency[i.measure] !== true));
		const unreviewed = systems.filter((s) => s.riskClass === "unclassified").length;
		const counts = { systems: triggered.length, missing: missing.length, unreviewed };
		if (missing.length) return make(spec, "gap", m.EU_REASON_TRANSPARENCY_GAP(euNames(missing), missing.length), counts);
		if (!triggered.length) {
			if (unreviewed) return make(spec, "no_evidence", m.EU_REASON_TRANSPARENCY_UNREVIEWED(unreviewed), counts);
			return make(spec, "not_applicable", m.EU_REASON_TRANSPARENCY_NONE, counts);
		}
		return make(spec, "met", m.EU_REASON_TRANSPARENCY_MET(triggered.length), counts);
	},
	/**
	 * SHIELD: EU AI Act Art. 73 — no serious incident is open past its
	 * reporting deadline and none in the period was reported late. Not
	 * applicable while none is recorded: the procedure is then attested.
	 */
	"eu.incidents": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "eu.incidents", sources: ["eu_ai_act"], evidence: [link("euIncidents")], period: windowOf(e) };
		if (!e.euAiAct) return unavailable(spec);
		const i = e.euAiAct.incidents;
		const counts = { incidents: i.total, open: i.open, overdue: i.overdue, late: i.lateInWindow, reported: i.reportedInWindow };
		if (!i.total) return make(spec, "not_applicable", m.EU_REASON_INCIDENTS_NONE, counts);
		if (i.overdue) return make(spec, "gap", m.EU_REASON_INCIDENTS_OVERDUE(i.overdue), counts);
		if (i.lateInWindow) return make(spec, "gap", m.EU_REASON_INCIDENTS_LATE(i.lateInWindow), counts);
		return make(spec, "met", m.EU_REASON_INCIDENTS_MET(i.total, i.reportedInWindow, i.open), counts);
	},
	"intake.decisions": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "intake.decisions", sources: ["intake"], evidence: [link("aiRequests"), link("inventory")], period: windowOf(e) };
		if (e.intake === null) return unavailable(spec);
		const intake = e.intake ?? { total: 0, decided: 0, waiting: 0, overdue: 0, reviewTargetDays: 0 };
		const counts = { requests: intake.total, decided: intake.decided, waiting: intake.waiting, overdue: intake.overdue };
		if (!intake.total) return make(spec, "not_applicable", m.CONTROLS_REASON_INTAKE_NONE, counts);
		if (intake.overdue > 0) return make(spec, "gap", m.CONTROLS_REASON_INTAKE_OVERDUE(intake.overdue, intake.reviewTargetDays), counts);
		return make(spec, "met", m.CONTROLS_REASON_INTAKE_MET(intake.total, intake.decided, intake.waiting), counts);
	},

	"inventory.registered": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "inventory.registered", sources: ["inventory"], evidence: [link("inventory")], period: inventoryPeriod(e) };
		if (!e.inventory) return unavailable(spec);
		const { total, active } = e.inventory.summary;
		const counts = { assets: total, active };
		if (!total) return make(spec, "no_evidence", m.CONTROLS_REASON_INVENTORY_EMPTY, counts);
		return make(spec, "met", m.CONTROLS_REASON_INVENTORY_REGISTERED(total, active, e.inventory.lookbackDays), counts);
	},

	"inventory.ownership": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "inventory.ownership", sources: ["inventory"], evidence: [link("inventoryUnowned"), link("inventory")], period: inventoryPeriod(e) };
		if (!e.inventory) return unavailable(spec);
		const { assets, owned } = e.inventory.ownership;
		const target = CONTROL_TARGETS.ownedPercent;
		const counts = { assets, owned, unowned: assets - owned, percentOwned: shown(owned, assets), targetPercent: target };
		if (!assets) return make(spec, "no_evidence", m.CONTROLS_REASON_INVENTORY_EMPTY, counts);
		const status = meetsTarget(owned, assets, target) ? "met" : "gap";
		return make(spec, status, m.CONTROLS_REASON_OWNERSHIP(owned, assets, counts.percentOwned, target), counts);
	},

	"inventory.review": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "inventory.review", sources: ["inventory"], evidence: [link("inventory")], period: inventoryPeriod(e) };
		if (!e.inventory) return unavailable(spec);
		const { assets, reviewed } = e.inventory.review;
		const { decisionsExpired } = e.inventory.summary;
		const target = CONTROL_TARGETS.reviewedPercent;
		const counts = {
			assets,
			reviewed,
			notReviewed: assets - reviewed,
			percentReviewed: shown(reviewed, assets),
			targetPercent: target,
			reviewMaxAgeDays: CONTROL_TARGETS.reviewMaxAgeDays,
			decisionsExpired,
		};
		if (!assets && !decisionsExpired) return make(spec, "no_evidence", m.CONTROLS_REASON_INVENTORY_EMPTY, counts);
		const reason = m.CONTROLS_REASON_REVIEW(reviewed, assets, counts.percentReviewed, target, CONTROL_TARGETS.reviewMaxAgeDays, decisionsExpired);
		const status = decisionsExpired > CONTROL_TARGETS.decisionsExpiredMax || !meetsTarget(reviewed, assets, target) ? "gap" : "met";
		return make(spec, status, reason, counts);
	},

	"inventory.risk_rated": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "inventory.risk_rated", sources: ["inventory"], evidence: [link("inventory")], period: inventoryPeriod(e) };
		if (!e.inventory) return unavailable(spec);
		const { current, rated } = e.inventory;
		const counts = { assets: current, rated, unrated: current - rated, highRisk: e.inventory.summary.highRisk, percentRated: pct(rated, current) };
		if (!current) return make(spec, "no_evidence", m.CONTROLS_REASON_INVENTORY_EMPTY, counts);
		if (rated >= current) return make(spec, "met", m.CONTROLS_REASON_RISK_MET(current, counts.highRisk), counts);
		return make(spec, "gap", m.CONTROLS_REASON_RISK_GAP(current - rated, current, counts.percentRated), counts);
	},

	"inventory.rejected_in_use": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "inventory.rejected_in_use", sources: ["inventory"], evidence: [link("inventoryRejected")], period: inventoryPeriod(e) };
		if (!e.inventory) return unavailable(spec);
		const { total, rejectedInUse } = e.inventory.summary;
		const counts = { assets: total, rejectedInUse };
		if (!total) return make(spec, "no_evidence", m.CONTROLS_REASON_INVENTORY_EMPTY, counts);
		if (rejectedInUse > CONTROL_TARGETS.rejectedInUseMax) return make(spec, "gap", m.CONTROLS_REASON_REJECTED_GAP(rejectedInUse), counts);
		return make(spec, "met", m.CONTROLS_REASON_REJECTED_MET, counts);
	},

	"models.approved_list": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "models.approved_list", sources: ["approved_models", "enforcement"], evidence: [link("aiTools")], period: windowOf(e) };
		if (!e.approvedModels || !e.enforcement) return unavailable(spec);
		const { enabled, providers, models } = e.approvedModels;
		const mode = e.enforcement.approvedModelsMode;
		const counts = { providers, models, enforced: enabled && modeOn(mode) ? 1 : 0, blocking: enabled && mode === "block" ? 1 : 0 };
		if (!enabled) return make(spec, "gap", m.CONTROLS_REASON_APPROVED_OFF, counts);
		if (!modeOn(mode)) return make(spec, "gap", m.CONTROLS_REASON_APPROVED_NOT_ENFORCED(providers, models), counts);
		return make(spec, "met", m.CONTROLS_REASON_APPROVED_MET(providers, models, m.CONTROLS_MODE_LABELS[mode] || mode), counts);
	},

	"models.unapproved_use": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "models.unapproved_use", sources: ["violations"], evidence: [link("violations"), link("aiTools")], period: windowOf(e) };
		if (!e.violations) return unavailable(spec);
		const t = tally([e.violations.unapproved_model, e.violations.ai_tool]);
		const counts = { events: t.total, stopped: t.stopped, warned: t.warned, through: t.through };
		if (!t.total) {
			return e.approvedModels?.enabled
				? make(spec, "met", m.CONTROLS_REASON_UNAPPROVED_NONE, counts)
				: make(spec, "no_evidence", m.CONTROLS_REASON_UNAPPROVED_NOT_CHECKED, counts);
		}
		if (t.through) return make(spec, "gap", m.CONTROLS_REASON_UNAPPROVED_GAP(t.through, t.total), counts);
		return make(spec, "met", m.CONTROLS_REASON_UNAPPROVED_HANDLED(t.total, t.stopped, t.warned), counts);
	},

	"data_protection.enabled": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "data_protection.enabled", sources: ["enforcement", "devices"], evidence: [link("sensitivePolicy")], period: windowOf(e) };
		if (!e.enforcement) return unavailable(spec);
		const label = (c: SensitiveChannelCoverage) => m.CONTROLS_CHANNEL_LABELS[c.channel] || c.channel;
		const channels = e.enforcement.sensitive.map((c) => ({ ...c, use: channelUse(e, c.channel) }));
		const counts: Record<string, number> = {
			channels: channels.length,
			channelsOn: channels.filter((c) => c.kindsOn > 0).length,
			channelsInUse: channels.filter((c) => c.use === "used").length,
		};
		for (const c of channels) counts[`${c.channel}Kinds`] = c.kindsOn;
		// A channel with protection off is a gap only where it is in use; when
		// use cannot be told, it is a gap, as it was before use was read.
		const gaps = channels.filter((c) => !c.kindsOn && c.use !== "unused");
		const idle = channels.filter((c) => !c.kindsOn && c.use === "unused");
		const on = channels.filter((c) => c.kindsOn > 0);
		const onText = on.map((c) => `${label(c)} ${m.CONTROLS_GUARD_ACTION_LABELS[c.strongest] || c.strongest}`).join(", ");
		const idleText = idle.length ? m.CONTROLS_REASON_SENSITIVE_IDLE(idle.map(label).join(", ")) : "";
		if (gaps.length) {
			const unknown = gaps.some((c) => c.use === "unknown") ? m.CONTROLS_REASON_USE_UNKNOWN : "";
			return make(spec, "gap", [m.CONTROLS_REASON_SENSITIVE_OFF_IN_USE(gaps.map(label).join(", ")), unknown].filter(Boolean).join(" "), counts);
		}
		if (!on.length) return make(spec, "not_applicable", m.CONTROLS_REASON_SENSITIVE_NO_CHANNEL, counts);
		return make(spec, "met", [m.CONTROLS_REASON_SENSITIVE_ON(onText), idleText].filter(Boolean).join(" "), counts);
	},

	"data_protection.violations": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "data_protection.violations", sources: ["violations"], evidence: [link("dataProtection"), link("violations")], period: windowOf(e) };
		if (!e.violations) return unavailable(spec);
		const t = tally([e.violations.sensitive_data]);
		const counts = { events: t.total, stopped: t.stopped, warned: t.warned, through: t.through };
		if (!t.total) {
			const on = e.enforcement?.sensitive.some((c) => c.kindsOn > 0);
			return on ? make(spec, "met", m.CONTROLS_REASON_SENSITIVE_NONE, counts) : make(spec, "no_evidence", m.CONTROLS_REASON_SENSITIVE_NOT_CHECKED, counts);
		}
		if (t.through) return make(spec, "gap", m.CONTROLS_REASON_SENSITIVE_THROUGH(t.through, t.total, t.stopped, t.warned), counts);
		return make(spec, "met", m.CONTROLS_REASON_SENSITIVE_HANDLED(t.total, t.stopped, t.warned), counts);
	},

	"injection.detection": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "injection.detection", sources: ["enforcement"], evidence: [link("codingPolicy"), link("injection")], period: windowOf(e) };
		if (!e.enforcement) return unavailable(spec);
		const { injectionMode, gatewayInjectionMode } = e.enforcement;
		const counts = { codingAgents: modeOn(injectionMode) ? 1 : 0, gateway: modeOn(gatewayInjectionMode) ? 1 : 0 };
		const mode = (v: string) => m.CONTROLS_MODE_LABELS[v] || v;
		if (counts.codingAgents && counts.gateway) return make(spec, "met", m.CONTROLS_REASON_INJECTION_MET(mode(injectionMode), mode(gatewayInjectionMode)), counts);
		const off = [!counts.codingAgents ? m.CONTROLS_CHANNEL_LABELS.coding_agents : "", !counts.gateway ? m.CONTROLS_CHANNEL_LABELS.gateway : ""].filter(Boolean);
		return make(spec, "gap", m.CONTROLS_REASON_INJECTION_OFF(off.join(", ")), counts);
	},

	"injection.detections": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "injection.detections", sources: ["violations"], evidence: [link("injection")], period: windowOf(e) };
		if (!e.violations) return unavailable(spec);
		const t = tally([e.violations.prompt_injection]);
		const counts = { detections: t.total, blocked: t.stopped, warned: t.warned, through: t.through };
		if (!t.total) {
			const on = modeOn(e.enforcement?.injectionMode) || modeOn(e.enforcement?.gatewayInjectionMode);
			return on ? make(spec, "met", m.CONTROLS_REASON_DETECTIONS_NONE, counts) : make(spec, "no_evidence", m.CONTROLS_REASON_DETECTIONS_NOT_CHECKED, counts);
		}
		if (t.through) return make(spec, "gap", m.CONTROLS_REASON_DETECTIONS_THROUGH(t.through, t.total), counts);
		return make(spec, "met", m.CONTROLS_REASON_DETECTIONS_HANDLED(t.total, t.stopped, t.warned), counts);
	},

	"audit.active": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "audit.active", sources: ["audit"], evidence: [link("auditLog")], period: windowOf(e) };
		if (!e.audit) return unavailable(spec);
		const counts = { records: e.audit.records };
		if (!e.audit.records) return make(spec, "gap", m.CONTROLS_REASON_AUDIT_NONE, counts);
		return make(spec, "met", m.CONTROLS_REASON_AUDIT_MET(e.audit.records), counts);
	},

	"retention.configured": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "retention.configured", sources: ["retention"], evidence: [link("overview"), link("legalHolds")], period: windowOf(e) };
		if (!e.retention) return unavailable(spec);
		const counts = { sources: e.retention.sources, activeHolds: e.retention.activeHolds };
		if (!e.retention.sources) return make(spec, "no_evidence", m.CONTROLS_REASON_RETENTION_NONE, counts);
		return make(spec, "met", m.CONTROLS_REASON_RETENTION_MET(e.retention.sources, e.retention.activeHolds), counts);
	},

	"alerting.configured": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "alerting.configured", sources: ["alerts"], evidence: [link("alertRules"), link("alertChannels")], period: windowOf(e) };
		if (!e.alerts) return unavailable(spec);
		const { rules, channels, coveredKinds } = e.alerts;
		const counts = { rules, channels, kindsCovered: coveredKinds.length, kindsTotal: GOVERNANCE_ALERT_KINDS.length };
		if (!coveredKinds.length) return make(spec, "gap", m.CONTROLS_REASON_ALERTS_NONE, counts);
		return make(spec, "met", m.CONTROLS_REASON_ALERTS_MET(coveredKinds.length, GOVERNANCE_ALERT_KINDS.length, channels, rules), counts);
	},

	"evaluations.running": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "evaluations.running", sources: ["evaluations"], evidence: [link("evaluations"), link("evaluationSettings")], period: windowOf(e) };
		if (!e.evaluations) return unavailable(spec);
		const runs = e.evaluations.byType.reduce((n, t) => n + t.runs, 0);
		const flagged = e.evaluations.byType.reduce((n, t) => n + t.flagged, 0);
		const counts: Record<string, number> = { runs, flagged, types: e.evaluations.byType.filter((t) => t.runs > 0).length };
		for (const t of e.evaluations.byType) if (/^[a-z0-9_]{1,40}$/i.test(t.evaluation)) counts[`runs_${t.evaluation.toLowerCase()}`] = t.runs;
		if (runs) {
			const types = e.evaluations.byType.filter((t) => t.runs > 0).map((t) => t.evaluation).join(", ");
			return make(spec, "met", m.CONTROLS_REASON_EVALUATIONS_MET(runs, types, flagged), counts);
		}
		if (!e.evaluations.configured) return make(spec, "gap", m.CONTROLS_REASON_EVALUATIONS_OFF, counts);
		return make(spec, "no_evidence", m.CONTROLS_REASON_EVALUATIONS_IDLE, counts);
	},

	"oversight.sequence_policies": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "oversight.sequence_policies", sources: ["sequence_policies"], evidence: [link("sequencePolicies"), link("violations")], period: windowOf(e) };
		if (!e.sequencePolicies) return unavailable(spec);
		const { total, active, blocking } = e.sequencePolicies;
		const counts = { policies: total, active, blocking };
		if (!active) return make(spec, "gap", m.CONTROLS_REASON_SEQUENCE_NONE, counts);
		return make(spec, "met", m.CONTROLS_REASON_SEQUENCE_MET(active, blocking), counts);
	},

	"oversight.coding_agents": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "oversight.coding_agents", sources: ["coding_agents", "enforcement"], evidence: [link("codingAgents"), link("codingPolicy")], period: windowOf(e) };
		if (!e.codingAgents) return unavailable(spec);
		const { sessions, permissionsBypassed } = e.codingAgents;
		const guard = e.enforcement?.agentGuard;
		const counts = { sessions, permissionsBypassed, guardOn: modeOn(guard) ? 1 : 0 };
		if (!sessions) return make(spec, "no_evidence", m.CONTROLS_REASON_CODING_NONE, counts);
		if (permissionsBypassed) return make(spec, "gap", m.CONTROLS_REASON_CODING_BYPASSED(permissionsBypassed, sessions), counts);
		return make(spec, "met", m.CONTROLS_REASON_CODING_MET(sessions, guard ? m.CONTROLS_MODE_LABELS[guard] || guard : m.CONTROLS_UNKNOWN), counts);
	},

	// SHIELD: activity provenance. Met when agents acted and (nearly) every
	// action names its agent and the person or principal it acted for; a gap
	// when agents were active and nothing was recorded, or too much is
	// unattributed.
	"provenance.recorded": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "provenance.recorded", sources: ["provenance"], evidence: [link("provenance"), link("codingAgents")], period: windowOf(e) };
		if (!e.provenance) return unavailable(spec);
		// SHIELD: recording switched off (PROVENANCE_ENABLED) — not enabled, not a gap.
		if (e.provenance.disabled) return make(spec, "not_applicable", m.CONTROLS_REASON_PROVENANCE_DISABLED, {});
		const { actions, attributed } = e.provenance;
		const agentsActive = (e.codingAgents?.sessions ?? 0) + (e.gateway?.total ?? 0);
		const counts = { actions, attributed, unattributed: actions - attributed, agentSessionsAndCalls: agentsActive };
		if (!actions) return agentsActive ? make(spec, "gap", m.CONTROLS_REASON_PROVENANCE_MISSING(agentsActive), counts) : make(spec, "no_evidence", m.CONTROLS_REASON_PROVENANCE_NONE, counts);
		const share = Math.floor((attributed / actions) * 100);
		// SHIELD: activity provenance integrity — records that were changed,
		// removed or reordered, or a checkpoint that does not verify, are a gap
		// whatever the attribution.
		const integrity = e.provenance.integrity;
		const withIntegrity = integrity
			? {
					...counts,
					integrityChecked: integrity.checked,
					checkpointsValid: integrity.checkpointsValid,
					checkpointFailures: integrity.checkpointFailures,
					erased: integrity.erased ?? 0,
					expired: integrity.expired ?? 0,
					writeFailed: integrity.writeFailed ?? 0,
				}
			: counts;
		if (integrity && !integrity.ok) return make(spec, "gap", m.CONTROLS_REASON_PROVENANCE_INTEGRITY_BROKEN(integrity.firstBrokenSeq, integrity.checkpointFailures), withIntegrity);
		const lost = integrity?.writeFailed ? ` ${m.CONTROLS_REASON_PROVENANCE_WRITE_FAILED(integrity.writeFailed)}` : "";
		const verified = integrity && integrity.checked ? ` ${m.CONTROLS_REASON_PROVENANCE_INTEGRITY_VERIFIED(integrity.checked, integrity.checkpointsValid, integrity.erased, integrity.expired)}${lost}` : lost;
		if (share >= CONTROL_TARGETS.provenanceAttributedPercent) return make(spec, "met", `${m.CONTROLS_REASON_PROVENANCE_MET(actions, share)}${verified}`, withIntegrity);
		return make(spec, "gap", m.CONTROLS_REASON_PROVENANCE_GAP(actions - attributed, actions, CONTROL_TARGETS.provenanceAttributedPercent), withIntegrity);
	},

	// SHIELD: developer standards — repository posture, over every connected repository.
	"repo.branch_protection": (e) => repoCheck(e, "repo.branch_protection"),
	"repo.required_reviews": (e) => repoCheck(e, "repo.required_reviews"),
	"repo.codeowners": (e) => repoCheck(e, "repo.codeowners"),
	"repo.secret_scanning": (e) => repoCheck(e, "repo.secret_scanning"),
	"repo.dependency_alerts": (e) => repoCheck(e, "repo.dependency_alerts"),
	"repo.code_scanning": (e) => repoCheck(e, "repo.code_scanning"),

	// SHIELD: code security — the AI components in apps' code are recorded by a current scan.
	"code.ai_bom": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "code.ai_bom", sources: ["code_scans"], evidence: [link("codeSecurity"), link("inventory")], period: windowOf(e) };
		if (e.codeScans === null) return unavailable(spec);
		const c = e.codeScans ?? NO_CODE_SCANS;
		const counts = { targets: c.targets, current: c.current, stale: c.stale.length, aiComponents: c.aiComponents, maxAgeDays: c.maxAgeDays };
		if (!c.targets) return make(spec, "no_evidence", m.CONTROLS_REASON_CODE_NONE, counts);
		if (!c.current) return make(spec, "no_evidence", m.CONTROLS_REASON_CODE_NOT_CURRENT(codeNames(c.stale), c.stale.length, c.maxAgeDays), counts);
		const note = c.stale.length ? ` ${m.CONTROLS_REASON_CODE_STALE(codeNames(c.stale), c.stale.length, c.maxAgeDays)}` : "";
		return make(spec, "met", `${m.CONTROLS_REASON_CODE_AI_BOM(c.current, c.aiComponents, c.maxAgeDays)}${note}`, counts);
	},

	// SHIELD: code security — critical and high vulnerabilities and code findings, and committed secrets, are fixed or accepted within the triage window.
	"code.findings_triaged": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "code.findings_triaged", sources: ["code_scans"], evidence: [link("codeSecurity")], period: windowOf(e) };
		if (e.codeScans === null) return unavailable(spec);
		const c = e.codeScans ?? NO_CODE_SCANS;
		const counts = { targets: c.targets, current: c.current, openSevere: c.openSevere, overdue: c.overdue, triageDays: c.triageDays };
		if (!c.targets) return make(spec, "no_evidence", m.CONTROLS_REASON_CODE_NONE, counts);
		if (!c.current) return make(spec, "no_evidence", m.CONTROLS_REASON_CODE_NOT_CURRENT(codeNames(c.stale), c.stale.length, c.maxAgeDays), counts);
		if (c.overdue > 0) return make(spec, "gap", m.CONTROLS_REASON_CODE_OVERDUE(c.overdue, c.triageDays), counts);
		return make(spec, "met", m.CONTROLS_REASON_CODE_TRIAGED(c.openSevere, c.triageDays), counts);
	},

	"third_party.vendors": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "third_party.vendors", sources: ["inventory"], evidence: [link("inventoryVendors")], period: inventoryPeriod(e) };
		if (!e.inventory) return unavailable(spec);
		const { total, owned, decided } = e.inventory.vendors;
		const counts = { vendors: total, owned, decided, unowned: total - owned, undecided: total - decided };
		if (!total) return make(spec, "no_evidence", m.CONTROLS_REASON_VENDORS_NONE, counts);
		if (owned >= total && decided >= total) return make(spec, "met", m.CONTROLS_REASON_VENDORS_MET(total), counts);
		return make(spec, "gap", m.CONTROLS_REASON_VENDORS_GAP(total - owned, total - decided, total), counts);
	},

	// SHIELD: third-party vendor oversight. Every vendor the procurement
	// standard covers (recorded, or seen by the AI inventory with nothing
	// recorded) has the due diligence the standard requires, none of it
	// expired. Judged against the default baseline while no standard is
	// approved. No vendor in scope: not applicable.
	"third_party.due_diligence": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "third_party.due_diligence", sources: ["vendors", "inventory"], evidence: [link("vendors")], period: inventoryPeriod(e) };
		if (e.vendors === null || !e.inventory) return unavailable(spec);
		const rows = (e.vendors?.rows ?? []).filter((r) => r.applies);
		const gaps = rows.filter((r) => r.dueDiligenceFailing.length);
		const expiring = rows.filter((r) => !r.dueDiligenceFailing.length && r.dueDiligenceExpiring.length).length;
		const standard = e.vendors?.standardVersion ?? null;
		const counts = { vendors: rows.length, current: rows.length - gaps.length, gaps: gaps.length, expiring, unrecorded: rows.filter((r) => !r.recorded).length, standardVersion: standard ?? 0 };
		const against = standard === null ? m.CONTROLS_VENDORS_AGAINST_DEFAULT : m.CONTROLS_VENDORS_AGAINST_VERSION(standard);
		if (!rows.length) return make(spec, "not_applicable", m.CONTROLS_REASON_DUE_DILIGENCE_NONE, counts);
		if (gaps.length) {
			const detail = gaps
				.slice(0, 10)
				.map((g) => (g.recorded ? `${g.name} (${g.dueDiligenceFailing.map((r) => m.VENDORS_REQUIREMENT_LABELS[r] ?? r).join(", ")})` : `${g.name} (${m.VENDORS_UNRECORDED})`))
				.join("; ");
			return make(spec, "gap", m.CONTROLS_REASON_DUE_DILIGENCE_GAP(gaps.length, rows.length, detail, against), counts);
		}
		return make(spec, "met", m.CONTROLS_REASON_DUE_DILIGENCE_MET(rows.length, expiring, against), counts);
	},

	// SHIELD: third-party vendor oversight. Every vendor in scope has a contract
	// recorded to give the organisation audit rights and to oblige the vendor to
	// cooperate with regulatory inquiries, whatever else the standard requires.
	"third_party.contract_terms": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "third_party.contract_terms", sources: ["vendors", "inventory"], evidence: [link("vendors")], period: inventoryPeriod(e) };
		if (e.vendors === null || !e.inventory) return unavailable(spec);
		const rows = (e.vendors?.rows ?? []).filter((r) => r.applies);
		const gaps = rows.filter((r) => r.termsMissing.length);
		const missing = (term: string) => gaps.filter((g) => g.termsMissing.includes(term as never)).length;
		const counts = { vendors: rows.length, withTerms: rows.length - gaps.length, gaps: gaps.length, noAuditRights: missing("audit_rights"), noCooperation: missing("regulatory_cooperation") };
		if (!rows.length) return make(spec, "not_applicable", m.CONTROLS_REASON_CONTRACT_TERMS_NONE, counts);
		if (gaps.length) {
			const detail = gaps
				.slice(0, 10)
				.map((g) => `${g.name} (${g.termsMissing.map((r) => m.VENDORS_REQUIREMENT_LABELS[r] ?? r).join(", ")})`)
				.join("; ");
			return make(spec, "gap", m.CONTROLS_REASON_CONTRACT_TERMS_GAP(gaps.length, rows.length, detail), counts);
		}
		return make(spec, "met", m.CONTROLS_REASON_CONTRACT_TERMS_MET(rows.length), counts);
	},

	// SHIELD: AI system impact assessments. Every in-scope AI system (an
	// application or agent in use, or a tool rated high risk) needs an approved
	// assessment whose next review date has not passed. None in scope: nothing
	// to assess, so the check does not apply.
	"impact.assessed": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "impact.assessed", sources: ["inventory", "impact_assessments"], evidence: [link("impactAssessments"), link("inventory")], period: inventoryPeriod(e) };
		if (!e.inventory || !e.impactAssessments) return unavailable(spec);
		const c = coverage(e.inventory.impactScope ?? [], e.impactAssessments, e.now);
		const counts = { inScope: c.inScope, assessed: c.assessed, overdue: c.overdue, missing: c.missing, inReview: c.inReview };
		if (!c.inScope) return make(spec, "not_applicable", m.CONTROLS_REASON_IMPACT_NONE, counts);
		if (c.overdue || c.missing) return make(spec, "gap", m.CONTROLS_REASON_IMPACT_GAP(c.assessed, c.inScope, c.overdue, c.missing), counts);
		return make(spec, "met", m.CONTROLS_REASON_IMPACT_MET(c.inScope), counts);
	},

	"third_party.key_hygiene": (e) => {
		const m = getMessage();
		const spec: Spec = { id: "third_party.key_hygiene", sources: ["inventory"], evidence: [link("keyHygiene"), link("inventoryKeys")], period: inventoryPeriod(e) };
		if (!e.inventory || !e.inventory.keyHygieneRead) return unavailable(spec);
		const { total, withIssues } = e.inventory.keys;
		const counts = { keys: total, withIssues };
		if (!total) return make(spec, "no_evidence", m.CONTROLS_REASON_KEYS_NONE, counts);
		if (withIssues) return make(spec, "gap", m.CONTROLS_REASON_KEYS_GAP(withIssues, total), counts);
		return make(spec, "met", m.CONTROLS_REASON_KEYS_MET(total), counts);
	},
};

// ---------------------------------------------------------------- per-trace findings, rolled up

/**
 * A finding category over the period, from the environment-level source that
 * records the same thing the per-trace report finds. `through` is what was not
 * stopped. Categories only a single trace can show (span errors, generation
 * health, agent loops) are not tracked at environment level.
 */
type Rollup = { observed: number; through: number } | "untracked" | "unavailable";

export function categoryRollup(e: ControlEvidence, category: GovernanceFindingCategory): Rollup {
	switch (category) {
		case "prompt_injection": {
			if (!e.violations) return "unavailable";
			const t = tally([e.violations.prompt_injection]);
			return { observed: t.total, through: t.through };
		}
		case "policy": {
			if (!e.violations) return "unavailable";
			const t = tally([e.violations.sensitive_data, e.violations.unapproved_model, e.violations.ai_tool, e.violations.sequence]);
			return { observed: t.total, through: t.through };
		}
		case "tool_misuse":
			// Calls the gateway denied: observed, and stopped.
			return e.gateway ? { observed: e.gateway.denied, through: 0 } : "unavailable";
		case "coding_agent":
			return e.codingAgents
				? { observed: e.codingAgents.permissionsBypassed + e.codingAgents.captureReduced, through: e.codingAgents.permissionsBypassed }
				: "unavailable";
		case "harness":
			return e.codingAgents ? { observed: e.codingAgents.subagentFanout, through: 0 } : "unavailable";
		case "evaluation":
			return e.evaluations ? { observed: e.evaluations.byType.reduce((n, t) => n + t.flagged, 0), through: 0 } : "unavailable";
		default:
			return "untracked";
	}
}

const ROLLUP_LINKS: Partial<Record<GovernanceFindingCategory, (keyof ReturnType<typeof links>)[]>> = {
	prompt_injection: ["injection"],
	policy: ["violations"],
	tool_misuse: ["agentAccess"],
	coding_agent: ["codingAgents"],
	harness: ["codingAgents"],
	evaluation: ["evaluations"],
};

const ROLLUP_SOURCES: Partial<Record<GovernanceFindingCategory, EvidenceSourceId>> = {
	prompt_injection: "violations",
	policy: "violations",
	tool_misuse: "gateway",
	coding_agent: "coding_agents",
	harness: "coding_agents",
	evaluation: "evaluations",
};

/** The control's per-trace finding categories over the period. */
export function findingsCheck(e: ControlEvidence, categories: GovernanceFindingCategory[]): CheckResult {
	const m = getMessage();
	const tracked = categories.filter((c) => categoryRollup(e, c) !== "untracked");
	const linkKeys = Array.from(new Set(tracked.flatMap((c) => ROLLUP_LINKS[c] || [])));
	const spec: Spec = {
		id: FINDINGS_CHECK_ID,
		sources: Array.from(new Set(tracked.map((c) => ROLLUP_SOURCES[c]!).filter(Boolean))),
		evidence: linkKeys.map(link),
		period: windowOf(e),
	};
	if (!tracked.length) return make(spec, "not_applicable", m.CONTROLS_REASON_FINDINGS_UNTRACKED);
	const counts: Record<string, number> = {};
	let observed = 0;
	let through = 0;
	let read = 0;
	for (const c of tracked) {
		const r = categoryRollup(e, c);
		if (typeof r === "string") continue;
		read += 1;
		counts[c] = r.observed;
		counts[`${c}_through`] = r.through;
		observed += r.observed;
		through += r.through;
	}
	if (!read) return make(spec, "no_evidence", m.CONTROLS_REASON_UNAVAILABLE, counts);
	const names = tracked.map((c) => m.CONTROLS_FINDING_CATEGORY_LABELS[c] || c).join(", ");
	if (through) return make(spec, "gap", m.CONTROLS_REASON_FINDINGS_THROUGH(through, observed, names), counts);
	if (observed) return make(spec, "met", m.CONTROLS_REASON_FINDINGS_STOPPED(observed, names), counts);
	return make(spec, "met", m.CONTROLS_REASON_FINDINGS_NONE(names), counts);
}
