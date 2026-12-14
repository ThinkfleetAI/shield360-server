// SHIELD: control status by framework — the export as a spreadsheet.
//
// Pure, and kept apart from the collector's CSV helpers so the controls can be
// exported without loading the collector's query stack. The same rules apply:
// a field is quoted when it needs to be, and a leading = + - @ is defused, as
// owners, justifications and evidence references are typed by people.

import type { ControlsExport } from "./types";
// SHIELD: control status history — every day of the range, not recorded where nothing was.
import { controlTimeline } from "./history-model";

type Cell = string | number | null | undefined;

export function controlsCsvField(cell: Cell): string {
	if (cell === null || cell === undefined) return "";
	if (typeof cell === "number") return Number.isFinite(cell) ? String(cell) : "";
	let text = cell;
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * One row per control, with its status, its Statement of Applicability entry
 * (on an attestable framework) and each check's status, then (SHIELD) its
 * history over the export's range: the period summary and each day's status,
 * `not_recorded` where no snapshot exists. The JSON export carries the same
 * entries in full.
 */
export function controlsCsv(report: ControlsExport): string {
	const header = [
		"framework",
		"control_id",
		"title",
		"status",
		"applicability",
		"justification",
		"owner",
		"evidence_ref",
		"review_cadence_days",
		"last_reviewed_at",
		"reviewed_by",
		"review_due_at",
		"attested_only",
		"checks",
		// SHIELD: the group (NIST AI RMF category) and whether some checks are met.
		"group",
		"partly_met",
		// SHIELD: control status history over the export's range.
		"history_from",
		"history_to",
		"history_days_recorded",
		"history_days_not_recorded",
		"history_met_days",
		"history_met_percent",
		"history_gap_days",
		"history_no_evidence_days",
		"history_not_applicable_days",
		"history_first_gap",
		"history_last_gap",
		"history_daily",
	];
	const history = report.history;
	const historyOf = (framework: string, controlId: string): Cell[] => {
		const control = history?.frameworks.find((f) => f.framework === framework)?.controls.find((c) => c.controlId === controlId);
		if (!history || !control) return ["", "", "", "", "", "", "", "", "", "", "", ""];
		const s = control.summary;
		const daily = controlTimeline(history.from, history.to, control.days).map((d) => `${d.day}=${d.status}`).join("; ");
		return [history.from, history.to, s.recorded, s.notRecorded, s.met, s.metPercent, s.gap, s.noEvidence, s.notApplicable, s.firstGap ?? "", s.lastGap ?? "", daily];
	};
	const rows: Cell[][] = report.frameworks.flatMap((f) =>
		f.controls.map((c) => [
			f.id,
			c.controlId,
			c.title,
			c.status,
			c.soa?.applicability ?? "",
			c.soa?.justification ?? "",
			c.soa?.owner ?? "",
			c.soa?.evidenceRef ?? "",
			c.soa ? c.soa.reviewCadenceDays : "",
			c.soa?.lastReviewedAt ?? "",
			c.soa?.reviewedBy ?? "",
			c.soa?.reviewDueAt ?? "",
			c.soa ? (c.attestedOnly ? "yes" : "no") : "",
			c.checks.map((k) => `${k.id}=${k.status}`).join("; "),
			c.group ?? "",
			c.partial ? "yes" : "no",
			...historyOf(f.id, c.controlId),
		])
	);
	// BOM, so Excel reads the file as UTF-8 rather than the local code page.
	return "﻿" + [header, ...rows].map((row) => row.map(controlsCsvField).join(",")).join("\r\n") + "\r\n";
}
