import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { DatasetError } from "./errors";
import {
	NAIC_LIMITS,
	buildDataProfiles,
	buildExhibitD,
	dictionaryFromCsv,
	emptyProfile,
	isNaicElement,
	isNaicUse,
	mergeFields,
	parseElementsInput,
	parseFieldsInput,
	type AssetDataProfile,
	type DataElementTag,
	type DictionaryField,
	type ExhibitD,
	type NaicElement,
} from "./naic";
import { getDataset, listDatasets, recordEvent, scrub } from "./store";
import type { Dataset } from "./types";

// SHIELD: NAIC Exhibit D — reading and writing a dataset's NAIC data element
// tags and its data dictionary, and the reads other parts of Shield360 call:
// one AI system's data profile, every system's profiles, and the Exhibit D
// grid for a line of business.
//
// The environment is always the caller's own: every read and write is scoped
// by it, and a dataset of another environment is not found. Writes replace
// the whole list in one transaction and record a step on the dataset with
// the name of what changed ("dataElements", "dataDictionary"), never values.
// Tags and fields describe the data; changing them does not propose an
// approved dataset again.

const TAG_SELECT = {
	id: true,
	datasetId: true,
	element: true,
	otherLabel: true,
	assetKey: true,
	uses: true,
	usage: true,
	outputUse: true,
	internalSource: true,
	vendorName: true,
	vendorKey: true,
	linesOfBusiness: true,
} as const;

type TagRow = { id: string; datasetId: string; element: string; otherLabel: string; assetKey: string; uses: string[]; usage: string; outputUse: string; internalSource: string; vendorName: string; vendorKey: string | null; linesOfBusiness: string[] };

/** A stored tag as read; a tag naming an element no longer known is left out. */
export function toTag(row: TagRow): DataElementTag | null {
	if (!isNaicElement(row.element)) return null;
	return {
		id: row.id,
		datasetId: row.datasetId,
		element: row.element,
		otherLabel: row.otherLabel,
		assetKey: row.assetKey,
		uses: row.uses.filter(isNaicUse),
		usage: row.usage,
		outputUse: row.outputUse,
		internalSource: row.internalSource,
		vendorName: row.vendorName,
		vendorKey: row.vendorKey,
		linesOfBusiness: row.linesOfBusiness,
	};
}

const ORDER = [{ element: "asc" as const }, { otherLabel: "asc" as const }, { assetKey: "asc" as const }];

async function tagsOf(tenantId: string, datasetIds?: string[]): Promise<DataElementTag[]> {
	const rows = (await prisma.aiDatasetElement.findMany({
		where: { databaseConfigId: tenantId, ...(datasetIds ? { datasetId: { in: datasetIds } } : {}) },
		select: TAG_SELECT,
		orderBy: ORDER,
		take: 20_000,
	})) as TagRow[];
	return rows.map(toTag).filter((t): t is DataElementTag => !!t);
}

/** A dataset of the environment, or a 404 refusal. */
async function datasetOf(tenantId: string, id: string): Promise<Dataset> {
	const found = await getDataset(tenantId, id);
	if (!found) throw new DatasetError(getMessage().DATASET_NOT_FOUND, 404);
	return found.dataset;
}

function writable(d: Dataset) {
	if (d.status === "retired") throw new DatasetError(getMessage().DATASET_RETIRED_READ_ONLY, 409);
}

// ---------------------------------------------------------------- element tags

/** The AI inventory's vendors, by key: what a tag may link its third party to. */
export async function inventoryVendors(tenantId: string): Promise<{ key: string; name: string }[]> {
	const { getInventory } = await import("@/lib/platform/governance/inventory");
	const inventory = await getInventory(tenantId).catch(() => null);
	return (inventory?.assets ?? [])
		.filter((a) => a.type === "vendor")
		.map((a) => ({ key: a.key, name: a.name }))
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, 500);
}

export async function listElements(tenantId: string, datasetId: string): Promise<{ dataset: Dataset; elements: DataElementTag[] }> {
	const dataset = await datasetOf(tenantId, datasetId);
	return { dataset, elements: await tagsOf(tenantId, [dataset.id]) };
}

/**
 * Replaces a dataset's element tags. A tag may name only an AI system the
 * dataset feeds, and only a vendor the environment's AI inventory knows; a
 * vendor key without a vendor name takes the inventory's name.
 */
export async function replaceElements(tenantId: string, datasetId: string, userId: string | null, body: unknown): Promise<{ dataset: Dataset; elements: DataElementTag[]; count: number }> {
	const m = getMessage();
	const dataset = await datasetOf(tenantId, datasetId);
	writable(dataset);
	const parsed = parseElementsInput(body, scrub, dataset.systems.map((s) => s.key));
	if (!parsed.ok) throw new DatasetError(m.NAIC_DATA_ELEMENT_INVALID(parsed.field, parsed.index));
	const keys = Array.from(new Set(parsed.value.map((t) => t.vendorKey).filter((k): k is string => !!k)));
	if (keys.length) {
		const vendors = new Map((await inventoryVendors(tenantId)).map((v) => [v.key, v.name]));
		if (keys.some((k) => !vendors.has(k))) throw new DatasetError(m.NAIC_DATA_UNKNOWN_VENDOR);
		for (const t of parsed.value) if (t.vendorKey && !t.vendorName) t.vendorName = (vendors.get(t.vendorKey) ?? "").slice(0, NAIC_LIMITS.vendorName);
	}
	await prisma.$transaction(async (tx) => {
		await tx.aiDatasetElement.deleteMany({ where: { datasetId: dataset.id, databaseConfigId: tenantId } });
		if (parsed.value.length) await tx.aiDatasetElement.createMany({ data: parsed.value.map((t) => ({ ...t, datasetId: dataset.id, databaseConfigId: tenantId })) });
	});
	await recordEvent(tenantId, dataset.id, "update", dataset.status, dataset.status, ["dataElements"], userId);
	return { dataset, elements: await tagsOf(tenantId, [dataset.id]), count: parsed.value.length };
}

// ---------------------------------------------------------------- data dictionary

const FIELD_SELECT = { name: true, description: true, dataType: true, source: true, element: true, sensitive: true } as const;

type FieldRow = { name: string; description: string; dataType: string; source: string; element: string | null; sensitive: boolean };

const toField = (r: FieldRow): DictionaryField => ({ ...r, element: isNaicElement(r.element) ? r.element : null });

async function fieldsOf(tenantId: string, datasetId: string): Promise<DictionaryField[]> {
	const rows = (await prisma.aiDatasetField.findMany({
		where: { datasetId, databaseConfigId: tenantId },
		select: FIELD_SELECT,
		orderBy: [{ position: "asc" }, { name: "asc" }],
		take: NAIC_LIMITS.fieldsPerDataset,
	})) as FieldRow[];
	return rows.map(toField);
}

export async function listFields(tenantId: string, datasetId: string): Promise<{ dataset: Dataset; fields: DictionaryField[] }> {
	const dataset = await datasetOf(tenantId, datasetId);
	return { dataset, fields: await fieldsOf(tenantId, dataset.id) };
}

async function writeFields(tenantId: string, dataset: Dataset, userId: string | null, fields: DictionaryField[]) {
	await prisma.$transaction(async (tx) => {
		await tx.aiDatasetField.deleteMany({ where: { datasetId: dataset.id, databaseConfigId: tenantId } });
		if (fields.length) await tx.aiDatasetField.createMany({ data: fields.map((f, position) => ({ ...f, position, datasetId: dataset.id, databaseConfigId: tenantId })) });
	});
	await recordEvent(tenantId, dataset.id, "update", dataset.status, dataset.status, ["dataDictionary"], userId);
}

/** Replaces a dataset's data dictionary with the fields in the body. */
export async function replaceFields(tenantId: string, datasetId: string, userId: string | null, body: unknown): Promise<{ dataset: Dataset; fields: DictionaryField[] }> {
	const dataset = await datasetOf(tenantId, datasetId);
	writable(dataset);
	const parsed = parseFieldsInput(body, scrub);
	if (!parsed.ok) throw new DatasetError(getMessage().NAIC_DATA_FIELD_INVALID(parsed.field, parsed.index));
	await writeFields(tenantId, dataset, userId, parsed.value);
	return { dataset, fields: await fieldsOf(tenantId, dataset.id) };
}

export type ImportMode = "replace" | "merge";
export const IMPORT_MODES: readonly ImportMode[] = ["replace", "merge"];

/**
 * Imports a data dictionary from CSV: `replace` swaps the whole dictionary,
 * `merge` replaces fields of the same name and adds the rest. Every row is
 * validated before anything is written; one bad row refuses the import.
 */
export async function importFields(tenantId: string, datasetId: string, userId: string | null, csv: string, mode: ImportMode): Promise<{ dataset: Dataset; fields: DictionaryField[]; imported: number }> {
	const m = getMessage();
	const dataset = await datasetOf(tenantId, datasetId);
	writable(dataset);
	const rows = dictionaryFromCsv(csv);
	if (!rows.ok) throw new DatasetError(m.NAIC_DATA_IMPORT_INVALID(rows.reason, rows.row));
	const parsed = parseFieldsInput({ fields: rows.value }, scrub);
	// Row numbers count the header: the first field is row 2.
	if (!parsed.ok) throw new DatasetError(m.NAIC_DATA_IMPORT_ROW_INVALID(parsed.field, parsed.index + 2));
	const fields = mode === "merge" ? mergeFields(await fieldsOf(tenantId, dataset.id), parsed.value) : parsed.value;
	if (fields.length > NAIC_LIMITS.fieldsPerDataset) throw new DatasetError(m.NAIC_DATA_IMPORT_INVALID("too_large", 0));
	await writeFields(tenantId, dataset, userId, fields);
	return { dataset, fields: await fieldsOf(tenantId, dataset.id), imported: parsed.value.length };
}

// ---------------------------------------------------------------- the reads other packages call

async function inputs(tenantId: string) {
	const datasets = await listDatasets(tenantId);
	const live = datasets.filter((d) => d.status !== "retired").map((d) => d.id);
	if (!live.length) return { datasets, tags: [] as DataElementTag[], fieldElements: new Map<string, NaicElement[]>() };
	const [tags, fieldRows] = await Promise.all([
		tagsOf(tenantId, live),
		prisma.aiDatasetField.findMany({ where: { databaseConfigId: tenantId, datasetId: { in: live }, element: { not: null } }, select: { datasetId: true, element: true }, take: 50_000 }),
	]);
	const fieldElements = new Map<string, NaicElement[]>();
	for (const r of fieldRows as { datasetId: string; element: string | null }[]) {
		if (!isNaicElement(r.element)) continue;
		const list = fieldElements.get(r.datasetId) ?? [];
		if (!list.includes(r.element)) list.push(r.element);
		fieldElements.set(r.datasetId, list);
	}
	return { datasets, tags, fieldElements };
}

/**
 * Every AI system's data profile in the environment, keyed by AI inventory
 * asset key: the datasets that feed it, the NAIC data elements it uses, their
 * sources and vendors, and the flags (external consumer data, protected
 * class, medical, NPI…) testing and risk tiering read.
 */
export async function readDataProfiles(tenantId: string): Promise<Record<string, AssetDataProfile>> {
	return Object.fromEntries(buildDataProfiles(await inputs(tenantId)));
}

/** One AI system's data profile; an empty profile when no registered dataset feeds it. */
export async function readDataProfile(tenantId: string, assetKey: string): Promise<AssetDataProfile> {
	return (await readDataProfiles(tenantId))[assetKey] ?? emptyProfile(assetKey);
}

/** The Exhibit D grid of the environment for one line of business (null: every line). */
export async function readExhibitD(tenantId: string, lineOfBusiness: string | null, now = new Date()): Promise<ExhibitD> {
	const { datasets, tags } = await inputs(tenantId);
	return buildExhibitD({ datasets, tags }, lineOfBusiness, now);
}
