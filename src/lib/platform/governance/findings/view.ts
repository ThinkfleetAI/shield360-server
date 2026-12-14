// SHIELD: findings — from stored rows to what the screens, exports and the
// evidence package carry. Pure.

import {
	DUE_STATUSES,
	FINDING_SEVERITIES,
	isFindingSeverity,
	isFindingSource,
	isFindingStatus,
	type EffectivenessBasis,
	type FindingEvent,
	type FindingEventAction,
	type FindingSeverity,
	type FindingStatus,
	type FindingView,
	type FindingsSummary,
} from "./types";

const DAY_MS = 86_400_000;

export type FindingRow = {
	id: string;
	source: string;
	framework: string;
	controlIds: string[];
	riskId: string | null;
	title: string;
	description: string;
	severity: string;
	owner: string;
	dueDate: Date;
	status: string;
	containment: string;
	rootCause: string;
	actionPlan: string;
	actionDoneAt: Date | null;
	effectivenessReviewAt: Date | null;
	effectivenessBasis: string | null;
	effectivenessReason: string;
	acceptanceJustification: string;
	acceptanceApprover: string;
	suggestionKey: string | null;
	sourceRecordId?: string | null;
	createdByUserId: string | null;
	createdAt: Date;
	updatedAt: Date;
	closedAt: Date | null;
};

export type FindingEventRow = {
	id: string;
	action: string;
	fromStatus: string | null;
	toStatus: string;
	changed: string[];
	basis: string | null;
	actorUserId: string | null;
	createdAt: Date;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const basisOf = (value: string | null): EffectivenessBasis | null => (value === "history" || value === "manual" ? value : null);

/** Whether a finding due on `dueDate` (a UTC day) is past due at `at`: its due day has ended. */
export const pastDue = (dueDate: Date | string, at: Date) => {
	const day = typeof dueDate === "string" ? Date.parse(`${dueDate}T00:00:00.000Z`) : Date.UTC(dueDate.getUTCFullYear(), dueDate.getUTCMonth(), dueDate.getUTCDate());
	return at.getTime() >= day + DAY_MS;
};

export function toFindingView(row: FindingRow, now: Date): FindingView {
	const status: FindingStatus = isFindingStatus(row.status) ? row.status : "open";
	return {
		id: row.id,
		source: isFindingSource(row.source) ? row.source : "manual",
		framework: row.framework,
		controlIds: row.controlIds ?? [],
		riskId: row.riskId,
		title: row.title,
		description: row.description,
		severity: isFindingSeverity(row.severity) ? row.severity : "medium",
		owner: row.owner,
		dueDate: row.dueDate.toISOString().slice(0, 10),
		status,
		containment: row.containment,
		rootCause: row.rootCause,
		actionPlan: row.actionPlan,
		actionDoneAt: iso(row.actionDoneAt),
		effectivenessReviewAt: iso(row.effectivenessReviewAt),
		effectivenessBasis: basisOf(row.effectivenessBasis),
		effectivenessReason: row.effectivenessReason,
		acceptanceJustification: row.acceptanceJustification,
		acceptanceApprover: row.acceptanceApprover,
		suggestionKey: row.suggestionKey,
		sourceRecordId: row.sourceRecordId ?? null,
		createdByUserId: row.createdByUserId,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		closedAt: iso(row.closedAt),
		overdue: DUE_STATUSES.includes(status) && pastDue(row.dueDate, now),
		reviewDue: status === "action_done" && !!row.effectivenessReviewAt && now.getTime() >= row.effectivenessReviewAt.getTime(),
	};
}

export function toFindingEvent(row: FindingEventRow): FindingEvent {
	return {
		id: row.id,
		action: row.action as FindingEventAction,
		fromStatus: isFindingStatus(row.fromStatus) ? row.fromStatus : null,
		toStatus: isFindingStatus(row.toStatus) ? row.toStatus : "open",
		changed: row.changed ?? [],
		basis: basisOf(row.basis),
		actorUserId: row.actorUserId,
		at: row.createdAt.toISOString(),
	};
}

/** The findings the list's filters leave (input.ts reads them). */
export function filterFindings(
	findings: FindingView[],
	filters: { status: FindingStatus | null; severity: FindingSeverity | null; owner: string | null; control: string | null; framework: string | null; overdue: boolean; stage?: "live" | "review_due" | null } | null
): FindingView[] {
	if (!filters) return findings;
	const owner = filters.owner?.toLowerCase() ?? null;
	return findings.filter(
		(f) =>
			(!filters.status || f.status === filters.status) &&
			(!filters.severity || f.severity === filters.severity) &&
			(!owner || f.owner.toLowerCase() === owner) &&
			(!filters.framework || f.framework === filters.framework) &&
			(!filters.control || f.controlIds.includes(filters.control)) &&
			(!filters.overdue || f.overdue) &&
			(!filters.stage || (filters.stage === "live" ? f.status !== "closed" && f.status !== "accepted" : f.reviewDue))
	);
}

/** The distinct owners, for the filter. */
export const ownersOf = (findings: FindingView[]) => Array.from(new Set(findings.map((f) => f.owner).filter(Boolean))).sort((a, b) => a.localeCompare(b));

export function summariseFindings(findings: FindingView[]): FindingsSummary {
	const bySeverity = Object.fromEntries(FINDING_SEVERITIES.map((s) => [s, 0])) as Record<FindingSeverity, number>;
	const summary: FindingsSummary = { total: findings.length, open: 0, overdue: 0, reviewDue: 0, accepted: 0, closed: 0, bySeverity };
	for (const f of findings) {
		if (f.status === "closed") summary.closed += 1;
		else if (f.status === "accepted") summary.accepted += 1;
		else {
			summary.open += 1;
			bySeverity[f.severity] += 1;
		}
		if (f.overdue) summary.overdue += 1;
		if (f.reviewDue) summary.reviewDue += 1;
	}
	return summary;
}
