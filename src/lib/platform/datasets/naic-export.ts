import getMessage from "@/constants/messages";
import { toCsv, type Cell } from "@/lib/platform/collector/spend-export";
import { DICTIONARY_COLUMNS, type DictionaryField, type ExhibitD } from "./naic";
import type { Dataset } from "./types";

// SHIELD: NAIC Exhibit D — the exports: the Exhibit D grid for a line of
// business, in the Supplement's columns, and one dataset's data dictionary.
// CSV for spreadsheets (formula-like values defused), JSON for systems.

export const NAIC_EXPORT_FORMATS = ["csv", "json"] as const;
export type NaicExportFormat = (typeof NAIC_EXPORT_FORMATS)[number];

const day = (iso: string) => iso.slice(0, 10);
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "line";

/** The Exhibit D grid as CSV: the form's header, a blank line, then the 25 rows in the Supplement's columns. */
export function exhibitDCsv(grid: ExhibitD): string {
	const m = getMessage();
	const systems = grid.systems.map((s) => `${s.name} (${s.key})`).join("; ");
	return toCsv([
		[m.NAIC_EXHIBIT_D_TITLE],
		[m.NAIC_EXHIBIT_D_CSV_LINE, grid.lineOfBusiness ?? m.NAIC_EXHIBIT_D_ALL_LINES],
		[m.NAIC_EXHIBIT_D_CSV_SYSTEMS, systems],
		[m.NAIC_EXHIBIT_D_CSV_DATE, day(grid.generatedAt)],
		[],
		m.NAIC_EXHIBIT_D_CSV_HEADERS as Cell[],
		...grid.rows.map((r): Cell[] => [
			r.ref,
			r.otherLabels.length ? `${r.label}: ${r.otherLabels.join("; ")}` : r.label,
			r.howUsed,
			r.internalSources.join("; "),
			r.vendors.map((v) => v.name).join("; "),
			r.datasets.map((d) => d.name).join("; "),
			r.systems.map((s) => `${s.name} (${s.key})`).join("; "),
		]),
	]);
}

export function exhibitDJson(grid: ExhibitD): string {
	return `${JSON.stringify({ schemaVersion: 1, exhibit: getMessage().NAIC_EXHIBIT_D_TITLE, ...grid }, null, 2)}\n`;
}

export const exhibitDFileName = (format: NaicExportFormat, line: string | null, at: Date) => `shield360-naic-exhibit-d_${line ? slug(line) : "all-lines"}_${day(at.toISOString())}.${format}`;

/** A data dictionary as CSV, in the columns an import reads back. */
export function dictionaryCsv(fields: DictionaryField[]): string {
	return toCsv([
		[...DICTIONARY_COLUMNS] as Cell[],
		...fields.map((f): Cell[] => [f.name, f.description, f.dataType, f.source, f.element ?? "", f.sensitive ? "yes" : "no"]),
	]);
}

export function dictionaryJson(dataset: Pick<Dataset, "id" | "name" | "version">, fields: DictionaryField[], at: Date): string {
	return `${JSON.stringify({ schemaVersion: 1, generatedAt: at.toISOString(), dataset: { id: dataset.id, name: dataset.name, version: dataset.version }, fields }, null, 2)}\n`;
}

export const dictionaryFileName = (format: NaicExportFormat, dataset: Pick<Dataset, "name">, at: Date) => `shield360-data-dictionary_${slug(dataset.name)}_${day(at.toISOString())}.${format}`;
