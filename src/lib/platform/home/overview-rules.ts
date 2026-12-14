import getMessage from "@/constants/messages";
import { isOverviewSectionId, OVERVIEW_SECTIONS } from "@/lib/platform/home/overview-types";
import type {
	AgentsSection,
	Attention,
	CardMeta,
	ComplianceSection,
	CostSection,
	FleetSection,
	GuardLevel,
	OverviewSectionId,
	SectionData,
	SetupStep,
	VisibilitySection,
} from "@/lib/platform/home/overview-types";

// The Home overview's rules: how each area's own numbers become a card, what
// counts as needing attention, and when a card has nothing to show yet.
//
// Pure, so the rules are tested apart from the queries that feed them.

/** A computer that has not checked in for this long has stopped reporting. */
export const STALE_AFTER_MS = 24 * 3600 * 1000;

const OVERVIEW_SECTION_COUNT = OVERVIEW_SECTIONS.length;

export const guardLevelOf = (value: unknown): GuardLevel => (value === "warn" || value === "block" ? value : "off");

const n = (value: unknown): number => {
	const parsed = typeof value === "number" ? value : Number(value);
	return Number.isFinite(parsed) ? parsed : 0;
};

const money = (value: unknown) => Math.round(n(value) * 100) / 100;

// ------------------------------------------------------------------ mappers

export function mapCost(report: {
	totals: { billed: number; savings: number; untrackedValue: number; unpricedResponses: number; unassignedSeatCost: number };
	shadow?: { items?: { status: string }[] } | null;
}, total?: number | null): CostSection {
	return {
		// SHIELD: the shared total AI cost when it was read; seats and usage alone
		// when no total was asked for. A total that was asked for and could not be
		// read (null) stays unknown: the card says so rather than show less.
		billed: total === null ? null : money(total ?? report.totals.billed),
		...(total === null ? { unread: ["billed" as const] } : {}),
		savings: money(report.totals.savings),
		untracked: money(report.totals.untrackedValue),
		shadowTools: (report.shadow?.items || []).filter((item) => item.status === "shadow").length,
		unpricedResponses: n(report.totals.unpricedResponses),
		unassignedSeatCost: money(report.totals.unassignedSeatCost),
	};
}

// SHIELD: kind tells a computer's collector from a browser extension or AI proxy; absent reads as a computer.
export type DeviceLike = { lastSeenAt: Date | string | null; revokedAt: Date | string | null; kind?: string | null };

/** SHIELD: the devices that are computers (the desktop collector), not browser extensions or AI proxies. */
const computersOnly = (devices: DeviceLike[]) => devices.filter((d) => !d.kind || d.kind === "machine");

/** Enrolled machines that still hold a token, split by whether they check in. */
export function deviceHealth(devices: DeviceLike[], now = Date.now()): { enrolled: number; reporting: number; stale: number } {
	const live = devices.filter((d) => !d.revokedAt);
	const reporting = live.filter((d) => d.lastSeenAt && now - new Date(d.lastSeenAt).getTime() <= STALE_AFTER_MS).length;
	return { enrolled: live.length, reporting, stale: live.length - reporting };
}

export function mapVisibility(
	summary: {
		developers?: unknown;
		previous_developers?: unknown;
		machines?: unknown;
		previous_machines?: unknown;
		app_hours?: unknown;
		previous_app_hours?: unknown;
	},
	devices: DeviceLike[] | null,
	now = Date.now()
): VisibilitySection {
	const hours = (value: unknown) => Math.round(n(value) * 10) / 10;
	// SHIELD: the Computers figure counts computers, so its denominator and stale count do too.
	const computerHealth = devices ? deviceHealth(computersOnly(devices), now) : null;
	return {
		people: n(summary.developers),
		previousPeople: n(summary.previous_developers),
		computers: n(summary.machines),
		previousComputers: n(summary.previous_machines),
		aiHours: hours(summary.app_hours),
		previousAiHours: hours(summary.previous_app_hours),
		staleComputers: computerHealth ? computerHealth.stale : null,
		enrolledComputers: computerHealth ? computerHealth.enrolled : null,
	};
}

export function mapCompliance(overview: {
	guard: { level: string };
	dataProtection: { blocked: number; redacted: number; warned: number };
	holds: { active: number };
	audit: { failedSignIns: number } | null;
	injection?: { events: number };
	policies?: { violations: number };
}): ComplianceSection {
	return {
		guardLevel: guardLevelOf(overview.guard.level),
		blocked: n(overview.dataProtection.blocked),
		redacted: n(overview.dataProtection.redacted),
		warned: n(overview.dataProtection.warned),
		activeHolds: n(overview.holds.active),
		failedSignIns: overview.audit ? n(overview.audit.failedSignIns) : null,
		injectionAttempts: n(overview.injection?.events),
		policyViolations: n(overview.policies?.violations),
	};
}

export function mapAgents(
	agents: { revokedAt: Date | string | null }[],
	calls: { total?: unknown; denied?: unknown },
	discovered: number | null
): AgentsSection {
	return {
		registered: agents.length,
		active: agents.filter((a) => !a.revokedAt).length,
		gatewayCalls: n(calls.total),
		deniedCalls: n(calls.denied),
		discovered,
	};
}

export function setupChecklist(input: { enrolled: number; connectors: number | null; guardLevel: GuardLevel }): SetupStep[] {
	const steps: SetupStep[] = [
		{ id: "collector", done: input.enrolled > 0, href: "/settings/collection" },
		{ id: "guard", done: input.guardLevel !== "off", href: "/compliance/policies?tab=sensitive-data" },
	];
	// A caller who cannot see connectors is not told to set one up.
	if (input.connectors !== null) steps.splice(1, 0, { id: "connector", done: input.connectors > 0, href: "/connectors" });
	return steps;
}

export function mapFleet(input: {
	devices: DeviceLike[];
	installKeys: { revokedAt: Date | string | null; expiresAt?: Date | string | null }[];
	connectors: number | null;
	guardLevel: unknown;
	siem?: { total: number; failing: number } | null;
	now?: number;
}): FleetSection {
	const now = input.now ?? Date.now();
	const health = deviceHealth(input.devices, now);
	const guardLevel = guardLevelOf(input.guardLevel);
	const installKeys = input.installKeys.filter(
		(k) => !k.revokedAt && (!k.expiresAt || new Date(k.expiresAt).getTime() > now)
	).length;
	return {
		...health,
		installKeys,
		connectors: input.connectors,
		guardLevel,
		checklist: setupChecklist({ enrolled: health.enrolled, connectors: input.connectors, guardLevel }),
		...(input.siem !== undefined ? { siem: input.siem } : {}),
	};
}

// ---------------------------------------------------------- attention rules

const when = (condition: boolean, item: Attention): Attention[] => (condition ? [item] : []);

export const ATTENTION_RULES: { [K in OverviewSectionId]: (data: SectionData[K]) => Attention[] } = {
	cost: (d) => [
		...when(d.shadowTools > 0, { key: "shadow_tools", count: d.shadowTools, href: "/costs" }),
		...when(d.unassignedSeatCost > 0, { key: "unassigned_seats", count: d.unassignedSeatCost, href: "/costs?tab=subscriptions" }),
		...when(d.unpricedResponses > 0, { key: "unpriced_responses", count: d.unpricedResponses, href: "/costs?tab=models" }),
		...when(!!d.budgets && d.budgets.atRisk + d.budgets.over > 0, {
			key: "budgets_at_risk",
			count: (d.budgets?.atRisk || 0) + (d.budgets?.over || 0),
			href: "/costs?tab=budgets",
		}),
	],
	visibility: (d) => [
		...when((d.staleComputers || 0) > 0, { key: "computers_stale", count: d.staleComputers || 0, href: "/visibility/computers" }),
	],
	compliance: (d) => [
		...when(d.blocked > 0, { key: "prompts_blocked", count: d.blocked, href: "/compliance/data-protection" }),
		...when(d.activeHolds > 0, { key: "legal_holds_active", count: d.activeHolds, href: "/compliance/legal-holds" }),
		...when((d.failedSignIns || 0) > 0, { key: "failed_sign_ins", count: d.failedSignIns || 0, href: "/compliance/audit-log" }),
		...when(d.guardLevel === "off", { key: "guard_off", count: 0, href: "/compliance/policies?tab=sensitive-data" }),
		// SHIELD: the AI inventory.
		...when((d.inventory?.notApproved || 0) > 0, { key: "inventory_not_approved", count: d.inventory?.notApproved || 0, href: "/compliance/ai-inventory?status=not_approved" }),
	],
	apps: (d) => [
		...when((d.errors || 0) > 0, { key: "telemetry_errors", count: d.errors || 0, href: "/telemetry?tab=exceptions" }),
		...when((d.evaluations?.failed || 0) > 0, { key: "evaluations_failed", count: d.evaluations?.failed || 0, href: "/evaluations" }),
		...when((d.agentTests?.regressed || 0) > 0, { key: "agent_tests_regressed", count: d.agentTests?.regressed || 0, href: "/agent-tests" }),
	],
	agents: (d) => [
		...when(d.deniedCalls > 0, { key: "gateway_denied", count: d.deniedCalls, href: "/agent-access?tab=activity" }),
	],
	build: () => [],
	fleet: (d) => [
		...when(d.enrolled === 0, { key: "no_collectors", count: 0, href: "/settings/collection" }),
		...when(d.enrolled > 0 && d.stale > 0, { key: "computers_stale", count: d.stale, href: "/visibility/computers" }),
		...when(d.connectors === 0, { key: "no_connectors", count: 0, href: "/connectors" }),
	],
	alerts: (d) => [...when(d.critical > 0, { key: "alerts_critical", count: d.critical, href: "/alerts" })],
};

/** Whether a card has nothing to report yet, and should say how to start. */
export const EMPTY_RULES: { [K in OverviewSectionId]: (data: SectionData[K]) => boolean } = {
	// SHIELD: a total that could not be read is not evidence of no spend.
	cost: (d) => !d.unread?.length && !d.billed && !d.untracked && !d.savings,
	visibility: (d) => !d.people && !d.computers && !d.aiHours,
	// The guard's mode and legal holds are worth showing even in a quiet week.
	compliance: () => false,
	// SHIELD: a number that could not be read is not evidence of no telemetry.
	apps: (d) => !d.unread?.length && !d.traces && !d.applications && !d.evaluations?.executions && !d.agentTests?.suites,
	agents: (d) => !d.registered && !d.discovered,
	build: (d) => !d.prompts && !d.secrets && !d.contexts && !d.documents && !d.memoryConnectors,
	fleet: (d) => !d.enrolled && !d.connectors,
	alerts: (d) => !d.open && !d.latest.length,
};

export function withMeta<K extends OverviewSectionId>(id: K, data: SectionData[K]): SectionData[K] & CardMeta {
	return {
		...data,
		attention: (ATTENTION_RULES[id] as (d: SectionData[K]) => Attention[])(data),
		empty: (EMPTY_RULES[id] as (d: SectionData[K]) => boolean)(data),
	};
}

/** The percentage change against the period before; null when there is nothing to compare. */
export function percentChange(now: number, before: number): number | null {
	if (!before) return null;
	return Math.round(((now - before) / before) * 100);
}

// ------------------------------------------------------------ the request

export type OverviewQuery = {
	timeLimit: { start?: string; end?: string };
	timezone?: string;
	sections?: OverviewSectionId[];
};

const asInstant = (raw: string): string | null => {
	const value = /^\d{10,16}$/.test(raw) ? Number(raw) : raw;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/**
 * Reads `?start=&end=&timezone=&sections=`. A date or a section that cannot be
 * read is refused rather than quietly replaced, so a broken link never shows a
 * different window than the one it names. Anything else in the query — a
 * database config id included — is ignored: the tenant comes from the session.
 */
export function parseOverviewQuery(params: URLSearchParams): [string | null, OverviewQuery | null] {
	const query: OverviewQuery = { timeLimit: {} };
	for (const key of ["start", "end"] as const) {
		const raw = params.get(key);
		if (raw === null || raw === "") continue;
		const instant = raw.length <= 64 ? asInstant(raw) : null;
		if (!instant) return [getMessage().HOME_OVERVIEW_INVALID_DATE(key), null];
		query.timeLimit[key] = instant;
	}
	const zone = params.get("timezone");
	if (zone) query.timezone = zone;
	const sections = params.get("sections");
	if (sections !== null && sections !== "") {
		const ids = Array.from(new Set(sections.split(",").map((s) => s.trim()).filter(Boolean)));
		if (!ids.length || ids.length > OVERVIEW_SECTION_COUNT || !ids.every(isOverviewSectionId)) {
			return [getMessage().HOME_OVERVIEW_INVALID_SECTIONS, null];
		}
		query.sections = ids as OverviewSectionId[];
	}
	return [null, query];
}
