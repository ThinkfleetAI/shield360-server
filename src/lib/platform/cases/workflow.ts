// SHIELD: security cases — the status workflow, SLA and ordering. Pure, so
// every rule is tested without a database.
//
//   new ─start→ investigating
//   new | investigating ─escalate→ escalated
//   new | investigating | escalated ─resolve→ resolved      (needs a resolution)
//   new | investigating | escalated ─dismiss→ dismissed     (needs a reason)
//   resolved | dismissed ─reopen→ investigating
//
// Escalating may also raise a corrective-action finding (records.ts); that is
// the escalation's side effect, not a status of its own.

import getMessage from "@/constants/messages";
import {
	CLOSED_CASE_STATUSES,
	SEVERITY_RISK,
	SLA_HOURS,
	TUNING_MIN_REVIEWED,
	type CaseAction,
	type CaseSeverity,
	type CaseStatus,
	type DismissReason,
	type QueueEntry,
	type TuningRow,
} from "./types";

const HOUR_MS = 3_600_000;

type Transition = { from: readonly CaseStatus[]; to: CaseStatus };

export const CASE_TRANSITIONS: Record<CaseAction, Transition> = {
	start: { from: ["new"], to: "investigating" },
	escalate: { from: ["new", "investigating"], to: "escalated" },
	resolve: { from: ["new", "investigating", "escalated"], to: "resolved" },
	dismiss: { from: ["new", "investigating", "escalated"], to: "dismissed" },
	reopen: { from: ["resolved", "dismissed"], to: "investigating" },
};

/** The actions a case in `status` can take next, in workflow order. */
export function nextCaseActions(status: CaseStatus): CaseAction[] {
	return (Object.keys(CASE_TRANSITIONS) as CaseAction[]).filter((a) => CASE_TRANSITIONS[a].from.includes(status));
}

export const isClosed = (status: CaseStatus) => CLOSED_CASE_STATUSES.includes(status);

export type CaseStepInput = { action: CaseAction; resolution?: string; dismissReason?: DismissReason; note?: string };
export type CaseStepPatch = Partial<{ status: CaseStatus; resolution: string; dismissReason: DismissReason | null; closedAt: Date | null; slaBreachAlertedAt: Date | null }>;
export type CaseRefusal = { err: string; status: 400 | 404 | 409 };

/** Applies one step to a case in `status`. */
export function applyCaseAction(status: CaseStatus, input: CaseStepInput, now: Date): [CaseRefusal | null, { to: CaseStatus; patch: CaseStepPatch } | null] {
	const m = getMessage();
	const transition = CASE_TRANSITIONS[input.action];
	if (!transition) return [{ err: m.CASE_INVALID_ACTION, status: 400 }, null];
	if (!transition.from.includes(status)) {
		return [{ err: m.CASE_ILLEGAL_TRANSITION(m.CASE_ACTION_LABELS[input.action] || input.action, m.CASE_STATUS_LABELS[status] || status), status: 409 }, null];
	}
	const to = transition.to;
	switch (input.action) {
		case "resolve": {
			const resolution = (input.resolution ?? "").trim();
			if (!resolution) return [{ err: m.CASE_RESOLUTION_REQUIRED, status: 400 }, null];
			return [null, { to, patch: { status: to, resolution, dismissReason: null, closedAt: now } }];
		}
		case "dismiss": {
			if (!input.dismissReason) return [{ err: m.CASE_DISMISS_REASON_REQUIRED, status: 400 }, null];
			const note = (input.note ?? "").trim();
			if (input.dismissReason === "other" && !note) return [{ err: m.CASE_DISMISS_NOTE_REQUIRED, status: 400 }, null];
			return [null, { to, patch: { status: to, dismissReason: input.dismissReason, resolution: note, closedAt: now } }];
		}
		case "reopen":
			// A reopened case can breach its SLA again.
			return [null, { to, patch: { status: to, closedAt: null, dismissReason: null, slaBreachAlertedAt: null } }];
		default:
			return [null, { to, patch: { status: to } }];
	}
}

/** When a case of this severity is due, opened at `from`. */
export function slaDueAt(severity: CaseSeverity, from: Date): Date {
	return new Date(from.getTime() + SLA_HOURS[severity] * HOUR_MS);
}

export const isBreached = (status: CaseStatus | "pending" | "reviewed", dueAt: Date, now: Date) =>
	status !== "reviewed" && !(CLOSED_CASE_STATUSES as readonly string[]).includes(status) && dueAt.getTime() < now.getTime();

/** A case's place in the queue: its severity's weight, raised by what its evidence says (0..100). */
export function caseRiskScore(severity: CaseSeverity, evidenceCount: number, extra = 0): number {
	const evidence = Math.min(10, Math.max(0, evidenceCount - 1));
	return Math.max(0, Math.min(100, Math.round(SEVERITY_RISK[severity] + evidence + extra)));
}

/** The severity a story's score or a detection's level stands for. */
export function severityFromLevel(level: string | null | undefined): CaseSeverity {
	switch (level) {
		case "critical":
			return "critical";
		case "high":
		case "warning":
			return "high";
		case "low":
		case "info":
			return "low";
		default:
			return "medium";
	}
}

/**
 * The reviewer inbox's order: what has breached its SLA first, then the
 * riskiest, then whatever is due soonest.
 */
export function sortQueue(entries: QueueEntry[]): QueueEntry[] {
	return [...entries].sort((a, b) => {
		if (a.breached !== b.breached) return a.breached ? -1 : 1;
		if (a.riskScore !== b.riskScore) return b.riskScore - a.riskScore;
		return Date.parse(a.dueAt) - Date.parse(b.dueAt);
	});
}

export type TuningInput = { key: string; kind: TuningRow["kind"]; label: string; outcome: "compliant" | "violation" | "false_positive" };

/** Outcomes grouped per policy or rule, with what they suggest. */
export function tuningStats(inputs: TuningInput[]): TuningRow[] {
	const rows = new Map<string, TuningRow>();
	for (const i of inputs) {
		const row = rows.get(i.key) ?? { key: i.key, kind: i.kind, label: i.label, reviewed: 0, compliant: 0, violation: 0, falsePositive: 0, falsePositiveRate: null, suggestion: "insufficient" as const };
		row.reviewed += 1;
		if (i.outcome === "compliant") row.compliant += 1;
		else if (i.outcome === "violation") row.violation += 1;
		else row.falsePositive += 1;
		rows.set(i.key, row);
	}
	return Array.from(rows.values())
		.map((row) => {
			if (row.reviewed < TUNING_MIN_REVIEWED) return { ...row, falsePositiveRate: null, suggestion: "insufficient" as const };
			const rate = row.falsePositive / row.reviewed;
			const hit = row.violation / row.reviewed;
			// Mostly noise: loosen. Finding real problems often: tighten (sample more, act sooner).
			const suggestion: TuningRow["suggestion"] = rate >= 0.5 ? "loosen" : hit >= 0.3 ? "tighten" : "keep";
			return { ...row, falsePositiveRate: Math.round(rate * 1000) / 1000, suggestion };
		})
		.sort((a, b) => b.reviewed - a.reviewed);
}
