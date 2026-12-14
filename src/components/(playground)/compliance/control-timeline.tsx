"use client";

/**
 * SHIELD: Compliance → Controls — a control's daily status over the period.
 *
 * One cell per UTC day, oldest on the left. A day without a snapshot is drawn
 * hollow and labelled "not recorded"; it never counts as met. The summary
 * line says how often the control was met, how many days had a gap, and the
 * first and last of them.
 */

import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import { controlTimeline, type ControlHistory, type HistoryStatus } from "@/lib/platform/governance/controls/history-model";

const CELL_TONE: Record<HistoryStatus, string> = {
	met: "bg-emerald-500 dark:bg-emerald-500",
	gap: "bg-red-500 dark:bg-red-500",
	no_evidence: "bg-amber-400 dark:bg-amber-500",
	not_applicable: "bg-stone-300 dark:bg-stone-600",
	not_recorded: "bg-transparent ring-1 ring-inset ring-stone-300 dark:ring-stone-700",
};

/** A day as the page shows it: the date in the reader's format, from a UTC yyyy-mm-dd day. */
export const historyDay = (day: string) => formatDateTime(`${day}T00:00:00.000Z`, { dateStyle: "medium", timeZone: "UTC" });

export function ControlTimeline({ controlId, from, to, history }: { controlId: string; from: string; to: string; history?: ControlHistory }) {
	const m = getMessage();
	const timeline = controlTimeline(from, to, history?.days ?? []);
	return (
		<div
			role="img"
			aria-label={m.CONTROLS_HISTORY_TIMELINE_LABEL(controlId, historyDay(from), historyDay(to))}
			className="flex h-3 w-full max-w-md items-stretch gap-px"
			data-testid={`control-timeline-${controlId}`}
		>
			{timeline.map(({ day, status }) => (
				<span
					key={day}
					data-status={status}
					title={m.CONTROLS_HISTORY_DAY(historyDay(day), m.CONTROLS_HISTORY_STATUS_LABELS[status] || status)}
					className={`min-w-[2px] flex-1 rounded-[1px] ${CELL_TONE[status]}`}
				/>
			))}
		</div>
	);
}

export function ControlHistorySummaryLine({ history, applicability }: { history?: ControlHistory; applicability?: string }) {
	const m = getMessage();
	if (!history) return null;
	const s = history.summary;
	// SHIELD: nobody has decided whether the control applies, and no day was met or a gap: "Undecided", not "Met 0% of days, gaps on 0 days".
	if (applicability === "undecided" && s.met + s.gap + s.notApplicable === 0) {
		return (
			<span className="text-xs text-stone-500 dark:text-stone-400" data-testid="control-history-undecided">
				{m.SOA_APPLICABILITY_LABELS.undecided}
			</span>
		);
	}
	// SHIELD: a control that did not apply on any recorded day was never meant to be met: no "Met 0% of days".
	if (s.notApplicable > 0 && s.met + s.gap + s.noEvidence === 0) {
		return (
			<span className="text-xs text-stone-500 dark:text-stone-400" data-testid="control-history-not-applicable">
				{m.CONTROLS_HISTORY_NOT_APPLICABLE}
			</span>
		);
	}
	const parts = [m.CONTROLS_HISTORY_SUMMARY(s.metPercent, s.gap)];
	if (s.firstGap && s.lastGap) parts.push(m.CONTROLS_HISTORY_GAPS(historyDay(s.firstGap), historyDay(s.lastGap)));
	if (s.notRecorded) parts.push(m.CONTROLS_HISTORY_NOT_RECORDED(s.notRecorded));
	return <span className="text-xs text-stone-500 dark:text-stone-400">{parts.join(" · ")}</span>;
}

/** The legend, so a hollow cell reads as "not recorded" and not as a status. */
export function ControlTimelineLegend() {
	const m = getMessage();
	const statuses: HistoryStatus[] = ["met", "gap", "no_evidence", "not_applicable", "not_recorded"];
	return (
		<span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
			{statuses.map((status) => (
				<span key={status} className="inline-flex items-center gap-1">
					<span className={`inline-block h-2.5 w-2.5 rounded-[1px] ${CELL_TONE[status]}`} />
					{m.CONTROLS_HISTORY_STATUS_LABELS[status]}
				</span>
			))}
		</span>
	);
}
