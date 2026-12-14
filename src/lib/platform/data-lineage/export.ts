import getMessage from "@/constants/messages";
import { toCsv, type Cell } from "@/lib/platform/collector/spend-export";
import type { LineageFlow, LineageReport } from "./types";

// SHIELD: data lineage — the export: every flow of the report as CSV or JSON.
// The same fields the screen shows: identifiers, classifications, counts and
// times. Nothing else exists to export.

export const EXPORT_FORMATS = ["csv", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const kindsCell = (flow: LineageFlow) =>
	Object.entries(flow.kinds)
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.map(([k, n]) => `${k} (${n})`)
		.join("; ");

export function lineageCsv(report: LineageReport): string {
	const m = getMessage();
	return toCsv([
		m.DATA_LINEAGE_CSV_HEADERS as Cell[],
		...report.flows.map((f): Cell[] => [
			f.origin,
			f.source?.type ?? "",
			f.source?.name ?? "",
			f.consumer.type,
			f.consumer.name,
			f.destination?.type ?? "",
			f.destination?.name ?? "",
			f.classes.join("; "),
			kindsCell(f),
			f.events,
			f.rows,
			f.people,
			f.outcomes.allowed,
			f.outcomes.warned,
			f.outcomes.masked,
			f.outcomes.blocked,
			f.outcomes.error,
			f.firstSeen,
			f.lastSeen,
		]),
	]);
}

/** The report as JSON: the window, the filters, the summary and every flow. */
export function lineageJson(report: LineageReport, generatedAt: Date): string {
	const { window, filters, summary, flows, truncated, unavailable } = report;
	return `${JSON.stringify({ schemaVersion: 1, generatedAt: generatedAt.toISOString(), window, filters, summary, truncated, unavailable, flows }, null, 2)}\n`;
}
