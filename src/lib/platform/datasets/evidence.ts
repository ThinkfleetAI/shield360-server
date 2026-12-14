// SHIELD: dataset registry — what controls, the evidence package and the EU
// AI Act technical documentation read. Identifiers, choices, dates, hashes and
// whether each governed item is recorded; never the free text (origin,
// collection method, legal notes, quality notes, preparation, retention), so
// nothing a person typed leaves the register through evidence.

import type { Dataset, DatasetSummary } from "./types";
import { summariseDatasets } from "./types";

/** One dataset as the controls check reads it. */
export type DatasetCheckRow = Pick<Dataset, "id" | "name" | "status" | "missing"> & { systemKeys: string[] };

export const checkRows = (datasets: Dataset[]): DatasetCheckRow[] =>
	datasets.map((d) => ({ id: d.id, name: d.name, status: d.status, missing: d.missing, systemKeys: d.systems.map((s) => s.key) }));

/** One dataset as an assessor reads it in the register summary and the Annex IV pack. */
export type DatasetRegisterRow = {
	id: string;
	name: string;
	purpose: Dataset["purpose"];
	usage: Dataset["usage"];
	status: Dataset["status"];
	approvedAt: string | null;
	/** Whether a second person approved it: always true for an approved dataset, kept explicit for the reader. */
	approvedByOther: boolean;
	ownerAssigned: boolean;
	sourceType: Dataset["sourceType"];
	provenanceRecorded: boolean;
	collectedFrom: string | null;
	collectedTo: string | null;
	licenseRecorded: boolean;
	legalBasis: Dataset["legalBasis"];
	dataClasses: Dataset["dataClasses"];
	sensitiveKinds: string[];
	personalData: boolean;
	specialCategories: boolean;
	/** Which Art. 10(2)–(3) points the examination answers, and when it was done. */
	qualityPoints: string[];
	qualityExaminedAt: string | null;
	preparationRecorded: boolean;
	retentionRecorded: boolean;
	version: string;
	checksum: string;
	locationRecorded: boolean;
	systems: { key: string; name: string }[];
	dictionaryTables: string[];
	lineageSources: string[];
	missing: Dataset["missing"];
};

export function registerRow(d: Dataset): DatasetRegisterRow {
	return {
		id: d.id,
		name: d.name,
		purpose: d.purpose,
		usage: d.usage,
		status: d.status,
		approvedAt: d.approvedAt,
		approvedByOther: d.status === "approved" && !!d.approvedByUserId && d.approvedByUserId !== d.proposedByUserId,
		ownerAssigned: !!d.ownerUserId,
		sourceType: d.sourceType,
		provenanceRecorded: !!d.origin.trim() && !!d.collectionMethod.trim(),
		collectedFrom: d.collectedFrom,
		collectedTo: d.collectedTo,
		licenseRecorded: !!d.license.trim(),
		legalBasis: d.legalBasis,
		dataClasses: d.dataClasses,
		sensitiveKinds: d.sensitiveKinds,
		personalData: d.personalData,
		specialCategories: d.specialCategories,
		qualityPoints: Object.keys(d.quality).sort(),
		qualityExaminedAt: d.qualityExaminedAt,
		preparationRecorded: !!d.preparation.trim(),
		retentionRecorded: !!d.retention.trim(),
		version: d.version,
		checksum: d.checksum,
		locationRecorded: !!d.location.trim(),
		systems: d.systems,
		dictionaryTables: d.dictionaryTables,
		lineageSources: d.lineageSources,
		missing: d.missing,
	};
}

export type DatasetRegisterSummary = { summary: DatasetSummary; datasets: DatasetRegisterRow[] };

export const registerSummary = (datasets: Dataset[]): DatasetRegisterSummary => ({ summary: summariseDatasets(datasets), datasets: datasets.map(registerRow) });

/**
 * Whether a system's data requirements (Annex IV 2(d)) are evidenced: at
 * least one approved dataset is linked to it and none linked to it lacks a
 * governed item.
 */
export function dataDocumented(rows: Pick<DatasetCheckRow, "status" | "missing" | "systemKeys">[], assetKey: string): boolean {
	const linked = rows.filter((r) => r.status !== "retired" && r.systemKeys.includes(assetKey));
	return linked.some((r) => r.status === "approved") && linked.every((r) => r.status === "approved" && !r.missing.length);
}
