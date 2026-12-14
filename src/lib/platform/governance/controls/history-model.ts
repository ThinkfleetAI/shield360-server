// SHIELD: control status history — the shapes and the pure parts.
//
// Once a day a job records each framework control's status in every
// environment for the UTC day that just ended (history.ts). A row keeps the
// status, how many of the control's checks had each status and short reason
// codes: the ids of the checks behind a gap or missing evidence. It never
// keeps a check's reason text, which can quote Statement of Applicability
// free text, nor raw events or user identifiers.
//
// A day with no row is "not recorded": the job did not run for it, or ran
// before the history existed. It never counts as met.
//
// Kept free of server imports so the screens can use it too.

import { CHECK_STATUSES, PERIOD_DAYS, type CheckStatus, type EvidenceCheckId, type FrameworkControls, type PeriodId } from "./types";

const DAY_MS = 86_400_000;

/**
 * How long snapshots are kept: three years (with a leap day), so an audit
 * period and the surveillance audits that follow it can still be shown. Older
 * rows are deleted by the job that writes them.
 */
export const CONTROL_HISTORY_RETENTION_DAYS = 3 * 365 + 1;
/** The longest range one history request or export may ask for. */
export const CONTROL_HISTORY_MAX_RANGE_DAYS = 366;
/**
 * Presence checks ("is it on, is it running, did anything happen") are
 * measured over this many days ending with the snapshot day, so a quiet
 * weekend does not read as a control failure.
 */
export const CONTROL_HISTORY_PRESENCE_WINDOW_DAYS = 7;
/**
 * Breach checks (things that went through, rejected tools in use, lapsed
 * decisions, violations, findings) are measured over the snapshot day alone,
 * so an incident shows on the day it happened and not for a week after.
 */
export const CONTROL_HISTORY_BREACH_WINDOW_DAYS = 1;

export type CheckWindowKind = "presence" | "breach";

/**
 * Which window each evidence check is measured over in the daily history.
 * Keyed by every check id, so a new check fails the type check until it is
 * classified. The per-trace findings roll-up is a breach check
 * (FINDINGS_WINDOW); the Statement of Applicability attestation reads no
 * window. Checks that read configuration or the inventory are presence
 * checks: their window changes nothing but the period they report.
 */
export const CHECK_WINDOWS: Record<EvidenceCheckId, CheckWindowKind> = {
	"inventory.registered": "presence",
	"inventory.ownership": "presence",
	// Lapsed approval decisions make this a gap.
	"inventory.review": "breach",
	"inventory.risk_rated": "presence",
	"inventory.rejected_in_use": "breach",
	"models.approved_list": "presence",
	"models.unapproved_use": "breach",
	"data_protection.enabled": "presence",
	"data_protection.violations": "breach",
	"injection.detection": "presence",
	"injection.detections": "breach",
	"audit.active": "presence",
	"retention.configured": "presence",
	"alerting.configured": "presence",
	"evaluations.running": "presence",
	"oversight.sequence_policies": "presence",
	// Sessions run with permissions bypassed make this a gap.
	"oversight.coding_agents": "breach",
	"third_party.vendors": "presence",
	"third_party.key_hygiene": "presence",
	// SHIELD: third-party vendor oversight — reads the records as they are now.
	"third_party.due_diligence": "presence",
	"third_party.contract_terms": "presence",
	// Unattributed agent actions and broken integrity make this a gap.
	"provenance.recorded": "breach",
	"repo.branch_protection": "presence",
	"repo.required_reviews": "presence",
	"repo.codeowners": "presence",
	"repo.secret_scanning": "presence",
	"repo.dependency_alerts": "presence",
	"repo.code_scanning": "presence",
	// SHIELD: code security — the latest scans and statuses as they are now.
	"code.ai_bom": "presence",
	"code.findings_triaged": "presence",
	// SHIELD: AI intake — reads the requests waiting now, not a window.
	"intake.decisions": "presence",
	// SHIELD: AI account identity — reads the accounts seen now, not a window.
	"accounts.company_only": "presence",
	// SHIELD: agent data gateway — reads the dictionary as it is now.
	"data.governed_access": "presence",
	// SHIELD: data lineage — the window's flows, against the catalog's owners as they are now.
	"data.lineage": "presence",
	// SHIELD: dataset registry — the register as it is now.
	"datasets.governed": "presence",
	// SHIELD: agent authorization — reads the agents and reviews as they are now.
	"agents.authorized": "presence",
	// SHIELD: agent identity coverage — reads the agents and their owners as they are now.
	"agents.owned": "presence",
	// SHIELD: AI system impact assessments. Reads what is recorded now, as the
	// inventory's rating check does, so the window changes only the period it
	// reports; a reassessment past its date is a gap on every day it stays so.
	"impact.assessed": "presence",
	// SHIELD: transports — reads the transports waiting now and every release so far, as intake does.
	"transports.controlled": "presence",
	// SHIELD: Microsoft 365 Copilot — reads the connectors as they are now, and the window's interactions.
	"copilot.interactions_recorded": "presence",
	// SHIELD: agent tests red teaming — reads the red-team runs of the 30 days before the window's end, not the window.
	"agent_tests.red_teamed": "presence",
	// SHIELD: AI risk register — reads the register as it is now.
	"risks.managed": "presence",
	// SHIELD: bias evaluations — like evaluations.running.
	"evaluations.bias": "presence",
	// SHIELD: SI RMF 2.0 resource-efficiency and override tracking — budgets and their overrides as they stand over the window.
	"cost.budgeted": "presence",
	"override.tracked": "presence",
	// SHIELD: EU AI Act — reads the traces table's TTL as it is now.
	"logs.retained_six_months": "presence",
	// SHIELD: EU AI Act — the records as they are now; the screening and late
	// reports are counted over the window, so they are breaches.
	"eu.literacy": "presence",
	"eu.prohibited_screening": "breach",
	"eu.classified": "presence",
	"eu.tech_docs": "presence",
	"eu.fria": "presence",
	"eu.registration": "presence",
	"eu.transparency": "presence",
	"eu.incidents": "breach",
};
/** The per-trace findings roll-up counts what went through: a breach check. */
export const FINDINGS_WINDOW: CheckWindowKind = "breach";

export const windowDaysOf = (kind: CheckWindowKind) => (kind === "presence" ? CONTROL_HISTORY_PRESENCE_WINDOW_DAYS : CONTROL_HISTORY_BREACH_WINDOW_DAYS);
/** Reason code for a control recorded as not applicable in the Statement of Applicability. */
export const SOA_NOT_APPLICABLE_REASON = "soa.not_applicable";

export type HistoryStatus = CheckStatus | "not_recorded";

export type CheckStatusCounts = Record<CheckStatus, number>;

/** One control on one day, as stored and as the API returns it. */
export type ControlDay = {
	/** yyyy-mm-dd, UTC. */
	day: string;
	status: CheckStatus;
	checks: CheckStatusCounts;
	/** Check ids behind a gap or missing evidence (gaps first), or `soa.not_applicable`. */
	reasons: string[];
};

/** A control's period at a glance. Percentages are of every day in the range, recorded or not. */
export type ControlHistorySummary = {
	days: number;
	recorded: number;
	notRecorded: number;
	met: number;
	gap: number;
	noEvidence: number;
	notApplicable: number;
	/** Whole percent of the range's days the control was met; rounded down so it never overstates. */
	metPercent: number;
	firstGap: string | null;
	lastGap: string | null;
};

export type ControlHistory = {
	controlId: string;
	summary: ControlHistorySummary;
	/** Recorded days only, oldest first; the rest of the range is not recorded. */
	days: ControlDay[];
};

export type ControlHistoryReport = {
	framework: string;
	from: string;
	to: string;
	/** The first day anything was recorded for this environment; null when nothing has been yet. */
	firstRecordedDay: string | null;
	/** Days of evidence behind presence checks, and behind breach checks (history-model.ts). */
	presenceWindowDays: number;
	breachWindowDays: number;
	retentionDays: number;
	controls: ControlHistory[];
};

/** The row shape history.ts writes, without its environment. */
export type SnapshotRow = {
	framework: string;
	controlId: string;
	status: CheckStatus;
	checksMet: number;
	checksGap: number;
	checksNoEvidence: number;
	checksNotApplicable: number;
	reasons: string[];
};

// ---------------------------------------------------------------- days

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** The UTC day of a date, as yyyy-mm-dd. */
export const dayKey = (date: Date) => date.toISOString().slice(0, 10);

/** Midnight UTC of a yyyy-mm-dd day, or null when it is not a real day. */
export function parseDay(value: unknown): Date | null {
	if (typeof value !== "string" || !DAY_PATTERN.test(value)) return null;
	const date = new Date(`${value}T00:00:00.000Z`);
	return Number.isFinite(date.getTime()) && dayKey(date) === value ? date : null;
}

export const startOfUtcDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);

/** Days from `from` to `to`, both included. */
export const daysInRange = (from: Date, to: Date) => Math.round((startOfUtcDay(to).getTime() - startOfUtcDay(from).getTime()) / DAY_MS) + 1;

/** Every day from `from` to `to`, both included, as yyyy-mm-dd. */
export function dayRange(from: string, to: string): string[] {
	const start = parseDay(from);
	const end = parseDay(to);
	if (!start || !end || start > end) return [];
	const out: string[] = [];
	for (let d = start; d <= end; d = addDays(d, 1)) out.push(dayKey(d));
	return out;
}

/** The UTC day that ended most recently: the one the daily job records. */
export const previousUtcDay = (now: Date) => addDays(startOfUtcDay(now), -1);

/** A period on the Controls page as a history range: its days, ending with the last full UTC day. */
export function historyRangeForPeriod(period: PeriodId, now = new Date()): { from: string; to: string } {
	const to = previousUtcDay(now);
	return { from: dayKey(addDays(to, -(PERIOD_DAYS[period] - 1))), to: dayKey(to) };
}

// ---------------------------------------------------------------- the range a request asks for

export type HistoryRangeError = "from" | "to" | "range";

/**
 * Checks `from` and `to` (yyyy-mm-dd, UTC): real days, `from` not after `to`,
 * `to` not after the last full day, `from` within the retention, and at most
 * CONTROL_HISTORY_MAX_RANGE_DAYS days. Returns the name of what is wrong.
 */
export function validateHistoryRange(from: unknown, to: unknown, now = new Date()): [HistoryRangeError | null, { from: string; to: string } | null] {
	const start = parseDay(from);
	if (!start) return ["from", null];
	const end = parseDay(to);
	if (!end) return ["to", null];
	if (start > end || end > previousUtcDay(now)) return ["range", null];
	if (start < addDays(startOfUtcDay(now), -CONTROL_HISTORY_RETENTION_DAYS)) return ["range", null];
	if (daysInRange(start, end) > CONTROL_HISTORY_MAX_RANGE_DAYS) return ["range", null];
	return [null, { from: dayKey(start), to: dayKey(end) }];
}

// ---------------------------------------------------------------- from a report to rows

/**
 * The rows for one environment's day: one per control, with its checks
 * counted by status and its reason codes. Takes nothing a person typed: no
 * check reason, no Statement of Applicability field but the applicability.
 */
export function snapshotRows(frameworks: FrameworkControls[]): SnapshotRow[] {
	return frameworks.flatMap((f) =>
		f.controls.map((c) => {
			const counts: CheckStatusCounts = { met: 0, gap: 0, no_evidence: 0, not_applicable: 0 };
			for (const check of c.checks) counts[check.status] += 1;
			const excluded = c.soa?.applicability === "not_applicable";
			const reasons = excluded
				? [SOA_NOT_APPLICABLE_REASON]
				: [
						...c.checks.filter((k) => k.status === "gap").map((k) => k.id),
						...c.checks.filter((k) => k.status === "no_evidence").map((k) => k.id),
					];
			return {
				framework: f.id,
				controlId: c.controlId,
				status: c.status,
				checksMet: counts.met,
				checksGap: counts.gap,
				checksNoEvidence: counts.no_evidence,
				checksNotApplicable: counts.not_applicable,
				reasons: Array.from(new Set(reasons)).filter(isReasonCode),
			};
		})
	);
}

/** Reason codes are check ids and the one Statement of Applicability code: `area.name`, nothing else. */
export const isReasonCode = (value: unknown): value is string => typeof value === "string" && /^[a-z_]{1,40}\.[a-z_]{1,40}$/.test(value);

// ---------------------------------------------------------------- reading it back

export const isCheckStatus = (value: unknown): value is CheckStatus => typeof value === "string" && (CHECK_STATUSES as readonly string[]).includes(value);

/** Each day of the range with its status; a day without a record is not recorded. */
export function controlTimeline(from: string, to: string, days: Pick<ControlDay, "day" | "status">[]): { day: string; status: HistoryStatus }[] {
	const byDay = new Map(days.map((d) => [d.day, d.status]));
	return dayRange(from, to).map((day) => ({ day, status: byDay.get(day) ?? "not_recorded" }));
}

export function summariseTimeline(timeline: { day: string; status: HistoryStatus }[]): ControlHistorySummary {
	const summary: ControlHistorySummary = {
		days: timeline.length,
		recorded: 0,
		notRecorded: 0,
		met: 0,
		gap: 0,
		noEvidence: 0,
		notApplicable: 0,
		metPercent: 0,
		firstGap: null,
		lastGap: null,
	};
	for (const { day, status } of timeline) {
		if (status === "not_recorded") {
			summary.notRecorded += 1;
			continue;
		}
		summary.recorded += 1;
		if (status === "met") summary.met += 1;
		else if (status === "no_evidence") summary.noEvidence += 1;
		else if (status === "not_applicable") summary.notApplicable += 1;
		else {
			summary.gap += 1;
			summary.firstGap ??= day;
			summary.lastGap = day;
		}
	}
	summary.metPercent = summary.days ? Math.floor((summary.met / summary.days) * 100) : 0;
	return summary;
}

/** A control's history for the range, from its recorded days. */
export function controlHistory(controlId: string, from: string, to: string, days: ControlDay[]): ControlHistory {
	const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
	return { controlId, summary: summariseTimeline(controlTimeline(from, to, sorted)), days: sorted };
}
