// The shape of the Home overview: one card per area of Shield360.
//
// Shared by the server that builds it and the screen that draws it, so it
// holds types and constants only — nothing that reaches a database.

import type { ModuleId, ModuleOrCore } from "@/lib/modules/catalog";

export const OVERVIEW_SECTIONS = ["cost", "visibility", "compliance", "apps", "agents", "build", "fleet", "alerts"] as const;
export type OverviewSectionId = (typeof OVERVIEW_SECTIONS)[number];

export const isOverviewSectionId = (value: unknown): value is OverviewSectionId =>
	typeof value === "string" && (OVERVIEW_SECTIONS as readonly string[]).includes(value);

/**
 * One area's answer. A section the caller may not read carries no data at all,
 * and one that failed or has nothing to read from says so without taking the
 * rest of the page with it.
 */
export type SectionResult<T> =
	| { status: "ok"; data: T }
	| { status: "error" }
	| { status: "forbidden" }
	| { status: "unavailable" }
	// SHIELD: product modules — the area is part of a module the organisation does not hold.
	| { status: "module_locked"; module: ModuleId };

/**
 * SHIELD: product modules — the module each card belongs to. Collectors
 * (fleet) and alerting are the platform's.
 */
export const SECTION_MODULES: Readonly<Record<OverviewSectionId, ModuleOrCore>> = Object.freeze({
	cost: "finance",
	visibility: "security",
	compliance: "compliance",
	// SHIELD: product modules — the app side of the Developer split: telemetry,
	// evaluations and agent tests (apps); prompts, vault, context and memory (build).
	apps: "observability",
	agents: "security",
	build: "observability",
	fleet: "core",
	alerts: "core",
});

export type GuardLevel = "off" | "warn" | "block";

/** Something in an area that needs a person to act. The screen words it. */
export type AttentionKey =
	| "shadow_tools"
	| "unpriced_responses"
	| "unassigned_seats"
	| "computers_stale"
	| "prompts_blocked"
	| "legal_holds_active"
	| "failed_sign_ins"
	| "guard_off"
	| "telemetry_errors"
	| "evaluations_failed"
	| "agent_tests_regressed"
	| "gateway_denied"
	| "no_collectors"
	| "no_connectors"
	| "alerts_critical"
	| "budgets_at_risk"
	// SHIELD: the AI inventory.
	| "inventory_not_approved";

export type Attention = { key: AttentionKey; count: number; href: string };

export type CostSection = {
	/**
	 * SHIELD: total AI cost (seats + API + cloud AI services), the figure Home's
	 * tile, Costs and Executive show. Null when it could not be read in time
	 * (`unread` says so): never a seats-only figure standing in for it.
	 */
	billed: number | null;
	/** SHIELD: card numbers that could not be read for this window. */
	unread?: "billed"[];
	savings: number;
	untracked: number;
	shadowTools: number;
	unpricedResponses: number;
	unassignedSeatCost: number;
	/** SHIELD: budgets in this project and environment; null when the caller may not read budgets. */
	budgets?: { total: number; atRisk: number; over: number } | null;
};

export type VisibilitySection = {
	people: number;
	previousPeople: number;
	computers: number;
	previousComputers: number;
	aiHours: number;
	previousAiHours: number;
	/** Enrolled computers that have not checked in lately; null when the caller cannot see enrolment. */
	staleComputers: number | null;
	/** SHIELD: computers enrolled with the collector (not browser extensions); null when the caller cannot see enrolment. */
	enrolledComputers?: number | null;
};

export type ComplianceSection = {
	guardLevel: GuardLevel;
	blocked: number;
	redacted: number;
	warned: number;
	activeHolds: number;
	/** Null unless the caller may read the audit log. */
	failedSignIns: number | null;
	/** SHIELD: prompt-injection detections in the window. */
	injectionAttempts: number;
	/** SHIELD: AI inventory assets outside the approved list, and not yet reviewed. Null when the caller cannot read the inventory, or it could not be read in time. */
	inventory?: { notApproved: number; unreviewed: number } | null;
	/** SHIELD: sequence-policy violations in the window. */
	policyViolations?: number;
};

/** SHIELD: an Apps card number that can be left unread for a window. */
export type AppsMetric = "traces" | "errors" | "applications";

export type AppsSection = {
	/** Null when the caller may not read request contents, as the Telemetry counts require. */
	traces: number | null;
	errors: number | null;
	applications: number | null;
	/** Null when the caller may not read evaluations. */
	evaluations: { executions: number; failed: number; previousFailed: number } | null;
	/** SHIELD: agent tests' latest pass rate; null when the caller may not read them. */
	agentTests?: { passRate: number | null; regressed: number; suites: number } | null;
	/**
	 * SHIELD: numbers the caller may read that failed or ran out of time for
	 * this window. They are null, and shown as not loaded rather than hidden by role.
	 */
	unread?: AppsMetric[];
};

export type AgentsSection = {
	registered: number;
	active: number;
	gatewayCalls: number;
	deniedCalls: number;
	/** Agents seen in telemetry; null when the caller may not read telemetry. */
	discovered: number | null;
};

export type BuildSection = {
	prompts: number | null;
	/** How many secrets — never which, and never their values. */
	secrets: number | null;
	contexts: number | null;
	documents: number | null;
	memoryConnectors: number | null;
};

export type SetupStepId = "collector" | "connector" | "guard";
export type SetupStep = { id: SetupStepId; done: boolean; href: string };

export type FleetSection = {
	enrolled: number;
	reporting: number;
	stale: number;
	installKeys: number;
	/** Vendor connectors in this project and environment; null when the caller may not read connectors. */
	connectors: number | null;
	guardLevel: GuardLevel;
	checklist: SetupStep[];
	/** SHIELD: SIEM export destinations and how many are failing; null when the caller may not read them. */
	siem?: { total: number; failing: number } | null;
};

/** SHIELD: open alerts in this project, and the latest three. */
export type AlertsSection = {
	open: number;
	critical: number;
	latest: {
		id: string;
		title: string;
		severity: "info" | "warning" | "critical";
		status: "firing" | "resolved";
		firedAt: string;
		link: string | null;
	}[];
};

export type SectionData = {
	cost: CostSection;
	visibility: VisibilitySection;
	compliance: ComplianceSection;
	apps: AppsSection;
	agents: AgentsSection;
	build: BuildSection;
	fleet: FleetSection;
	alerts: AlertsSection;
};

/** What every card carries beside its own numbers. */
export type CardMeta = { attention: Attention[]; empty: boolean };

export type OverviewSections = {
	[K in OverviewSectionId]?: SectionResult<SectionData[K] & CardMeta>;
};

export type HomeOverview = {
	window: { start: string; end: string };
	sections: OverviewSections;
};
