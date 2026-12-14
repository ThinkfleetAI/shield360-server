import getMessage from "@/constants/messages";
import { toCsv, type Cell } from "@/lib/platform/collector/spend-export";
import type { Dataset, DatasetFilters } from "./types";

// SHIELD: dataset registry — the export: the environment's register as CSV
// or JSON, for the people who keep it. The same fields the screen shows; never
// any data of the dataset, which Shield360 does not hold.

export const EXPORT_FORMATS = ["csv", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

export function datasetsCsv(datasets: Dataset[]): string {
	const m = getMessage();
	return toCsv([
		[...m.DATASETS_CSV_HEADERS, ...m.NAIC_DATA_DATASETS_CSV_HEADERS] as Cell[],
		...datasets.map((d): Cell[] => [
			d.id,
			d.name,
			d.purpose,
			d.status,
			d.ownerUserId ?? "",
			d.sourceType,
			d.origin,
			d.collectionMethod,
			d.collectedFrom ?? "",
			d.collectedTo ?? "",
			d.license,
			d.legalBasis ?? "",
			d.dataClasses.join("; "),
			d.sensitiveKinds.join("; "),
			d.personalData ? "yes" : "no",
			d.specialCategories ? "yes" : "no",
			Object.keys(d.quality).sort().join("; "),
			d.qualityExaminedAt ?? "",
			d.retention,
			d.version,
			d.checksum,
			d.location,
			d.systems.map((s) => `${s.name} (${s.key})`).join("; "),
			d.dictionaryTables.join("; "),
			d.lineageSources.join("; "),
			d.missing.join("; "),
			d.approvedAt ?? "",
			d.updatedAt,
			// SHIELD: NAIC flags and Exhibit B 3i privacy.
			d.externalConsumerData ? "yes" : "no",
			d.sensitiveAttributes.join("; "),
			d.privacyNotice,
			d.npiPresent === null ? "" : d.npiPresent ? "yes" : "no",
		]),
	]);
}

export function datasetsJson(datasets: Dataset[], filters: DatasetFilters, generatedAt: Date): string {
	return `${JSON.stringify({ schemaVersion: 1, generatedAt: generatedAt.toISOString(), filters, datasets }, null, 2)}\n`;
}

export const exportFileName = (format: ExportFormat, at: Date) => `shield360-datasets_${day(at.toISOString())}.${format}`;
