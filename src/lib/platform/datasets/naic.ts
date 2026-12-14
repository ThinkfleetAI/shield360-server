// SHIELD: NAIC Exhibit D — the data feeding each AI system, in the shape of
// the NAIC AI Systems Evaluation Supplement's Exhibit D ("AI Model Data"),
// and the Exhibit B 3i privacy facts about a dataset.
//
// A dataset of the registry is tagged with the NAIC data element types it
// holds. A tag says how an AI model uses the element (an operational input,
// a training or a testing input, and how the output is used in operations),
// where it comes from (an internal source and/or a third-party vendor, linked
// to the AI inventory's vendor key when the inventory knows the vendor) and
// the lines of business it serves. A tag may name one AI system the dataset
// feeds, or apply to every system it feeds.
//
// The data dictionary describes the dataset's fields: name, description,
// type, source, the NAIC element type a field is, and whether it is sensitive.
//
// Pure and client-safe: the screens, the store and the exports share it.
// What a dataset records about its data, never the data itself.

import getMessage from "@/constants/messages";
import { parseCsv } from "@/lib/platform/finance/chargeback/csv";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import type { Dataset, DatasetPurpose, DatasetStatus, Scrub } from "./types";

/**
 * The 25 data element types of Exhibit D, in the Supplement's order: the
 * position is the "Ref" column (1–25). Their wording is the Supplement's own,
 * kept in the messages (NAIC_EXHIBIT_D_ELEMENT_LABELS).
 */
export const NAIC_ELEMENTS = [
	"aerial_imagery",
	"age_gender_ethnicity_race",
	"insurance_risk_score",
	"crime_statistics",
	"criminal_convictions",
	"driving_behavior",
	"education_level",
	"facial_body_analysis",
	"geocoding",
	"geo_demographics",
	"household_composition",
	"image_video_analysis",
	"income",
	"job_history",
	"loss_experience",
	"medical",
	"natural_catastrophe_hazard",
	"online_social_media",
	"personal_financial_information",
	"reasonable_accommodations",
	"telematics_ubi",
	"vehicle_data",
	"voice_analysis",
	"weather",
	"other",
] as const;
export type NaicElement = (typeof NAIC_ELEMENTS)[number];

/** The Exhibit D "Ref" of an element: 1–25. */
export const elementRef = (element: NaicElement) => NAIC_ELEMENTS.indexOf(element) + 1;

/** How an AI model uses an element: as an input in operations, or as training or testing data. */
export const NAIC_USES = ["operational", "training", "testing"] as const;
export type NaicUse = (typeof NAIC_USES)[number];

/** Protected-class and medical attributes a dataset may hold. */
export const SENSITIVE_ATTRIBUTES = ["age", "gender", "ethnicity_race", "national_origin", "religion", "disability", "marital_status", "sexual_orientation", "medical", "genetic"] as const;
export type SensitiveAttribute = (typeof SENSITIVE_ATTRIBUTES)[number];
const MEDICAL_ATTRIBUTES: ReadonlySet<string> = new Set(["medical", "genetic"]);

/** Elements that are data about consumers: from a third party, they make a dataset external consumer data. */
export const CONSUMER_ELEMENTS: ReadonlySet<NaicElement> = new Set<NaicElement>([
	"age_gender_ethnicity_race",
	"insurance_risk_score",
	"criminal_convictions",
	"driving_behavior",
	"education_level",
	"facial_body_analysis",
	"geo_demographics",
	"household_composition",
	"income",
	"job_history",
	"medical",
	"online_social_media",
	"personal_financial_information",
	"reasonable_accommodations",
	"telematics_ubi",
	"voice_analysis",
]);

export const NAIC_LIMITS = {
	otherLabel: 120,
	usage: 1000,
	outputUse: 1000,
	source: 300,
	vendorName: 200,
	lineOfBusiness: 80,
	linesOfBusiness: 20,
	elementsPerDataset: 100,
	privacyNotice: 500,
	fieldName: 128,
	fieldDescription: 500,
	fieldType: 40,
	fieldSource: 200,
	fieldsPerDataset: 500,
	/** Characters of CSV a data dictionary import reads. */
	csv: 500_000,
} as const;

const has = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);
export const isNaicElement = (v: unknown): v is NaicElement => has(NAIC_ELEMENTS, v);
export const isNaicUse = (v: unknown): v is NaicUse => has(NAIC_USES, v);
export const isSensitiveAttribute = (v: unknown): v is SensitiveAttribute => has(SENSITIVE_ATTRIBUTES, v);
export const isVendorKey = (v: unknown): v is string => isAssetKey(v) && (v as string).startsWith("vendor:");

/** The Supplement's wording of an element; "Other" with its label when it has one. */
export function elementLabel(element: NaicElement, otherLabel = ""): string {
	const m = getMessage();
	const label = m.NAIC_EXHIBIT_D_ELEMENT_LABELS[element] ?? element;
	return element === "other" && otherLabel ? `${label}: ${otherLabel}` : label;
}

// ---------------------------------------------------------------- element tags

export type DataElementTag = {
	id: string;
	datasetId: string;
	element: NaicElement;
	/** The label of an "Other: Non-Traditional Data Elements" tag; "" for the 24 named types. */
	otherLabel: string;
	/** The AI system this tag is about, or "" for every system the dataset feeds. */
	assetKey: string;
	uses: NaicUse[];
	/** How the AI model uses the data. */
	usage: string;
	/** How the model's output is used within operations. */
	outputUse: string;
	internalSource: string;
	vendorName: string;
	/** The AI inventory's `vendor:` key of the third party, when the inventory knows it. */
	vendorKey: string | null;
	/** Lines of business; none means every line. */
	linesOfBusiness: string[];
};

export type ElementInput = Omit<DataElementTag, "id" | "datasetId">;
export type ElementField = "body" | "elements" | "element" | "otherLabel" | "assetKey" | "uses" | "usage" | "outputUse" | "source" | "vendorKey" | "linesOfBusiness" | "duplicate";
export type ElementsResult = { ok: true; value: ElementInput[] } | { ok: false; field: ElementField; index: number };

function text(raw: unknown, max: number, scrub: Scrub): string | undefined {
	if (raw === undefined || raw === null) return "";
	if (typeof raw !== "string" || raw.length > max * 4) return undefined;
	return scrub(raw.trim()).slice(0, max);
}

/** Lines of business as stored: trimmed, de-duplicated ignoring case, at most 20 of 80 characters. */
export function parseLinesOfBusiness(raw: unknown): string[] | undefined {
	if (raw === undefined || raw === null) return [];
	const items = typeof raw === "string" ? raw.split(/[;,\n]/) : raw;
	if (!Array.isArray(items)) return undefined;
	const out: string[] = [];
	for (const v of items) {
		if (typeof v !== "string") return undefined;
		const t = v.replace(/\s+/g, " ").trim();
		if (!t) continue;
		if (t.length > NAIC_LIMITS.lineOfBusiness || /[\u0000-\u001f\u007f]/.test(t)) return undefined;
		if (!out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
	}
	return out.length > NAIC_LIMITS.linesOfBusiness ? undefined : out;
}

/**
 * A dataset's element tags from a request body `{ elements: [...] }`: the
 * whole list, replacing the stored one. `systemKeys` are the AI systems the
 * dataset feeds; a tag may name only one of them. Returns the first field
 * refused and the tag's position.
 */
export function parseElementsInput(body: unknown, scrub: Scrub, systemKeys: readonly string[]): ElementsResult {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body", index: -1 };
	const list = (body as { elements?: unknown }).elements;
	if (!Array.isArray(list) || list.length > NAIC_LIMITS.elementsPerDataset) return { ok: false, field: "elements", index: -1 };
	const out: ElementInput[] = [];
	const seen = new Set<string>();
	for (let index = 0; index < list.length; index++) {
		const raw = list[index];
		const fail = (field: ElementField): ElementsResult => ({ ok: false, field, index });
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("body");
		const r = raw as Record<string, unknown>;
		if (!isNaicElement(r.element)) return fail("element");
		const otherLabel = text(r.otherLabel, NAIC_LIMITS.otherLabel, scrub);
		if (otherLabel === undefined) return fail("otherLabel");
		if (r.element === "other" ? !otherLabel : otherLabel) return fail("otherLabel");
		const assetKey = r.assetKey === undefined || r.assetKey === null ? "" : r.assetKey;
		if (typeof assetKey !== "string" || (assetKey && !systemKeys.includes(assetKey))) return fail("assetKey");
		if (!Array.isArray(r.uses) || !r.uses.length || r.uses.some((u) => !isNaicUse(u))) return fail("uses");
		const uses = NAIC_USES.filter((u) => (r.uses as unknown[]).includes(u));
		const usage = text(r.usage, NAIC_LIMITS.usage, scrub);
		if (usage === undefined) return fail("usage");
		const outputUse = text(r.outputUse, NAIC_LIMITS.outputUse, scrub);
		if (outputUse === undefined) return fail("outputUse");
		const internalSource = text(r.internalSource, NAIC_LIMITS.source, scrub);
		const vendorName = text(r.vendorName, NAIC_LIMITS.vendorName, scrub);
		if (internalSource === undefined || vendorName === undefined) return fail("source");
		let vendorKey: string | null = null;
		if (r.vendorKey !== undefined && r.vendorKey !== null && r.vendorKey !== "") {
			if (!isVendorKey(r.vendorKey)) return fail("vendorKey");
			vendorKey = r.vendorKey;
		}
		// Every element comes from somewhere: inside the company, a third party, or both.
		if (!internalSource && !vendorName && !vendorKey) return fail("source");
		const linesOfBusiness = parseLinesOfBusiness(r.linesOfBusiness);
		if (!linesOfBusiness) return fail("linesOfBusiness");
		const id = `${r.element}\u0000${otherLabel.toLowerCase()}\u0000${assetKey}`;
		if (seen.has(id)) return fail("duplicate");
		seen.add(id);
		out.push({ element: r.element, otherLabel, assetKey, uses, usage, outputUse, internalSource, vendorName, vendorKey, linesOfBusiness });
	}
	return { ok: true, value: out };
}

// ---------------------------------------------------------------- data dictionary

export type DictionaryField = {
	name: string;
	description: string;
	dataType: string;
	source: string;
	element: NaicElement | null;
	sensitive: boolean;
};

export type DictionaryFieldName = "body" | "fields" | "name" | "description" | "dataType" | "source" | "element" | "sensitive" | "duplicate";
export type FieldsResult = { ok: true; value: DictionaryField[] } | { ok: false; field: DictionaryFieldName; index: number };

const FIELD_NAME = /^[^\u0000-\u001f\u007f]{1,128}$/;

function oneField(r: Record<string, unknown>, scrub: Scrub): DictionaryField | DictionaryFieldName {
	const name = typeof r.name === "string" ? r.name.trim() : "";
	if (!name || name.length > NAIC_LIMITS.fieldName || !FIELD_NAME.test(name)) return "name";
	const description = text(r.description, NAIC_LIMITS.fieldDescription, scrub);
	if (description === undefined) return "description";
	const dataType = text(r.dataType, NAIC_LIMITS.fieldType, (s) => s);
	if (dataType === undefined) return "dataType";
	const source = text(r.source, NAIC_LIMITS.fieldSource, scrub);
	if (source === undefined) return "source";
	let element: NaicElement | null = null;
	if (r.element !== undefined && r.element !== null && r.element !== "") {
		if (!isNaicElement(r.element)) return "element";
		element = r.element;
	}
	if (r.sensitive !== undefined && typeof r.sensitive !== "boolean") return "sensitive";
	return { name, description, dataType, source, element, sensitive: r.sensitive === true };
}

/** A dataset's data dictionary from a request body `{ fields: [...] }`: the whole list, replacing the stored one. */
export function parseFieldsInput(body: unknown, scrub: Scrub): FieldsResult {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body", index: -1 };
	const list = (body as { fields?: unknown }).fields;
	if (!Array.isArray(list) || list.length > NAIC_LIMITS.fieldsPerDataset) return { ok: false, field: "fields", index: -1 };
	const out: DictionaryField[] = [];
	const seen = new Set<string>();
	for (let index = 0; index < list.length; index++) {
		const raw = list[index];
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, field: "body", index };
		const f = oneField(raw as Record<string, unknown>, scrub);
		if (typeof f === "string") return { ok: false, field: f, index };
		if (seen.has(f.name.toLowerCase())) return { ok: false, field: "duplicate", index };
		seen.add(f.name.toLowerCase());
		out.push(f);
	}
	return { ok: true, value: out };
}

/** The data dictionary's CSV columns, as exported and as an import reads them. */
export const DICTIONARY_COLUMNS = ["name", "description", "dataType", "source", "element", "sensitive"] as const;

const HEADER_ALIASES: Record<string, (typeof DICTIONARY_COLUMNS)[number]> = {
	name: "name",
	field: "name",
	"field name": "name",
	column: "name",
	description: "description",
	type: "dataType",
	"data type": "dataType",
	datatype: "dataType",
	source: "source",
	"naic element": "element",
	"naic data element": "element",
	element: "element",
	sensitive: "sensitive",
};

/** An element named in a CSV cell: its key, its Ref (1–25) or the Supplement's wording. */
export function elementFromCell(cell: string): NaicElement | null | undefined {
	const t = cell.trim();
	if (!t) return null;
	if (isNaicElement(t)) return t;
	if (/^\d{1,2}$/.test(t)) return NAIC_ELEMENTS[Number(t) - 1] ?? undefined;
	const labels = getMessage().NAIC_EXHIBIT_D_ELEMENT_LABELS as Record<string, string>;
	const found = NAIC_ELEMENTS.find((e) => (labels[e] ?? "").toLowerCase() === t.toLowerCase());
	return found ?? undefined;
}

const YES = new Set(["yes", "y", "true", "1", "x"]);
const NO = new Set(["no", "n", "false", "0", ""]);

/** A cell as written, without the apostrophe an export put before a formula-like value. */
const cellText = (cell: string | undefined) => (cell ?? "").replace(/^'(?=[=+\-@])/, "").trim();

export type CsvImportResult = { ok: true; value: Record<string, unknown>[] } | { ok: false; reason: "empty" | "header" | "too_large" | "element" | "sensitive"; row: number };

/**
 * Data dictionary rows from a CSV with a header row. The header names the
 * columns, in any order and case: name (or field, column), description, type
 * (or data type), source, NAIC element (key, Ref or the Supplement's wording)
 * and sensitive (yes / no). Only the name column is required. The rows still
 * go through parseFieldsInput.
 */
export function dictionaryFromCsv(csv: string): CsvImportResult {
	if (csv.length > NAIC_LIMITS.csv) return { ok: false, reason: "too_large", row: 0 };
	const rows = parseCsv(csv).filter((r) => r.some((c) => c.trim()));
	if (!rows.length) return { ok: false, reason: "empty", row: 0 };
	const header = rows[0].map((h) => HEADER_ALIASES[h.trim().toLowerCase()] ?? null);
	if (!header.includes("name")) return { ok: false, reason: "header", row: 1 };
	if (rows.length - 1 > NAIC_LIMITS.fieldsPerDataset) return { ok: false, reason: "too_large", row: 0 };
	const out: Record<string, unknown>[] = [];
	for (let i = 1; i < rows.length; i++) {
		const rec: Record<string, unknown> = {};
		header.forEach((col, c) => {
			if (col) rec[col] = cellText(rows[i][c]);
		});
		if (rec.element !== undefined) {
			const element = elementFromCell(String(rec.element));
			if (element === undefined) return { ok: false, reason: "element", row: i + 1 };
			rec.element = element;
		}
		if (rec.sensitive !== undefined) {
			const v = String(rec.sensitive).toLowerCase();
			if (YES.has(v)) rec.sensitive = true;
			else if (NO.has(v)) rec.sensitive = false;
			else return { ok: false, reason: "sensitive", row: i + 1 };
		}
		out.push(rec);
	}
	return { ok: true, value: out };
}

/** Fields an import merges into the stored ones: a name already there is replaced in place, a new one is added at the end. */
export function mergeFields(stored: DictionaryField[], incoming: DictionaryField[]): DictionaryField[] {
	const out = [...stored];
	for (const f of incoming) {
		const at = out.findIndex((o) => o.name.toLowerCase() === f.name.toLowerCase());
		if (at >= 0) out[at] = f;
		else out.push(f);
	}
	return out;
}

// ---------------------------------------------------------------- what an AI system's data says

export type ProfileDataset = { id: string; name: string; status: DatasetStatus; purpose: DatasetPurpose };

export type ProfileElement = Omit<DataElementTag, "id"> & { ref: number; label: string };

/**
 * What the registry says about the data feeding one AI system: the datasets
 * that feed it, the NAIC data elements it uses, their sources and vendors,
 * and the flags testing and risk tiering read.
 */
export type AssetDataProfile = {
	assetKey: string;
	datasets: ProfileDataset[];
	elements: ProfileElement[];
	sources: { internal: string[]; thirdParty: { name: string; vendorKey: string | null }[] };
	/** AI inventory `vendor:` keys of its third-party data vendors. */
	vendorKeys: string[];
	/** Lines of business its data elements name; empty when none names one. */
	linesOfBusiness: string[];
	flags: {
		/** Third-party data about consumers: a dataset says so, or a consumer element comes from a vendor. */
		externalConsumerData: boolean;
		/** Protected-class data: Age, Gender, Ethnicity/Race and the like. */
		protectedClass: boolean;
		/** Medical data, including biometrics and genetic information. */
		medical: boolean;
		sensitiveAttributes: SensitiveAttribute[];
		/** Nonpublic personal information, as a dataset records it. */
		npi: boolean;
		personalData: boolean;
		specialCategories: boolean;
		/** It is trained or tested on data from a third party. */
		thirdPartyTrainingData: boolean;
	};
};

export type ProfileInputs = {
	datasets: Dataset[];
	tags: DataElementTag[];
	/** The NAIC element types each dataset's data dictionary names, by dataset id. */
	fieldElements?: Map<string, NaicElement[]>;
};

const uniq = <T>(values: T[]) => Array.from(new Set(values));

/** The systems a tag applies to: the one it names, or every system its dataset feeds. */
const systemsOfTag = (tag: Pick<DataElementTag, "assetKey">, dataset: Pick<Dataset, "systems">) => (tag.assetKey ? [tag.assetKey] : dataset.systems.map((s) => s.key));

/** An empty profile: what an AI system no dataset feeds has. */
export function emptyProfile(assetKey: string): AssetDataProfile {
	return {
		assetKey,
		datasets: [],
		elements: [],
		sources: { internal: [], thirdParty: [] },
		vendorKeys: [],
		linesOfBusiness: [],
		flags: { externalConsumerData: false, protectedClass: false, medical: false, sensitiveAttributes: [], npi: false, personalData: false, specialCategories: false, thirdPartyTrainingData: false },
	};
}

/**
 * Every AI system's data profile, keyed by asset key. Retired datasets are
 * left out: they no longer feed anything.
 */
export function buildDataProfiles({ datasets, tags, fieldElements = new Map() }: ProfileInputs): Map<string, AssetDataProfile> {
	const live = new Map(datasets.filter((d) => d.status !== "retired").map((d) => [d.id, d]));
	const profiles = new Map<string, AssetDataProfile>();
	const of = (key: string) => {
		let p = profiles.get(key);
		if (!p) profiles.set(key, (p = emptyProfile(key)));
		return p;
	};
	for (const d of Array.from(live.values())) {
		for (const s of d.systems) {
			const p = of(s.key);
			p.datasets.push({ id: d.id, name: d.name, status: d.status, purpose: d.purpose });
			const f = p.flags;
			if (d.externalConsumerData) f.externalConsumerData = true;
			if (d.npiPresent) f.npi = true;
			if (d.personalData) f.personalData = true;
			if (d.specialCategories) f.specialCategories = true;
			f.sensitiveAttributes = uniq([...f.sensitiveAttributes, ...d.sensitiveAttributes]);
			for (const e of fieldElements.get(d.id) ?? []) {
				if (e === "age_gender_ethnicity_race") f.protectedClass = true;
				if (e === "medical") f.medical = true;
			}
		}
	}
	for (const tag of tags) {
		const d = live.get(tag.datasetId);
		if (!d) continue;
		for (const key of systemsOfTag(tag, d)) {
			if (!d.systems.some((s) => s.key === key)) continue;
			const p = of(key);
			const { id: _id, ...rest } = tag;
			p.elements.push({ ...rest, ref: elementRef(tag.element), label: elementLabel(tag.element, tag.otherLabel) });
			if (tag.internalSource && !p.sources.internal.includes(tag.internalSource)) p.sources.internal.push(tag.internalSource);
			const vendor = tag.vendorName || tag.vendorKey || "";
			if (vendor && !p.sources.thirdParty.some((t) => t.name === vendor && t.vendorKey === tag.vendorKey)) p.sources.thirdParty.push({ name: vendor, vendorKey: tag.vendorKey });
			if (tag.vendorKey && !p.vendorKeys.includes(tag.vendorKey)) p.vendorKeys.push(tag.vendorKey);
			for (const lob of tag.linesOfBusiness) if (!p.linesOfBusiness.some((l) => l.toLowerCase() === lob.toLowerCase())) p.linesOfBusiness.push(lob);
			const thirdParty = !!(tag.vendorName || tag.vendorKey);
			if (thirdParty && CONSUMER_ELEMENTS.has(tag.element)) p.flags.externalConsumerData = true;
			if (thirdParty && (tag.uses.includes("training") || tag.uses.includes("testing"))) p.flags.thirdPartyTrainingData = true;
			if (tag.element === "age_gender_ethnicity_race") p.flags.protectedClass = true;
			if (tag.element === "medical") p.flags.medical = true;
		}
	}
	for (const p of Array.from(profiles.values())) {
		const attrs = p.flags.sensitiveAttributes;
		if (attrs.some((a) => !MEDICAL_ATTRIBUTES.has(a))) p.flags.protectedClass = true;
		if (attrs.some((a) => MEDICAL_ATTRIBUTES.has(a))) p.flags.medical = true;
		p.flags.sensitiveAttributes = SENSITIVE_ATTRIBUTES.filter((a) => attrs.includes(a));
		p.elements.sort((a, b) => a.ref - b.ref || a.otherLabel.localeCompare(b.otherLabel));
	}
	return profiles;
}

// ---------------------------------------------------------------- Exhibit D

export type ExhibitDRow = {
	ref: number;
	element: NaicElement;
	/** The Supplement's wording. */
	label: string;
	/** Labels of "Other" elements. */
	otherLabels: string[];
	used: boolean;
	uses: NaicUse[];
	/** (2) How the AI model uses this data, and how the output is used within operations. */
	howUsed: string;
	/** (3) Internal data source(s). */
	internalSources: string[];
	/** (4) Third-party data source / vendor name(s). */
	vendors: { name: string; vendorKey: string | null }[];
	datasets: { id: string; name: string }[];
	systems: { key: string; name: string }[];
};

export type ExhibitD = {
	/** The line of business the grid answers for; null for every line. */
	lineOfBusiness: string | null;
	/** Every line of business the environment's data elements name. */
	linesOfBusiness: string[];
	generatedAt: string;
	/** The AI systems or models that rely on the data in the grid. */
	systems: { key: string; name: string }[];
	rows: ExhibitDRow[];
};

/** Whether a tag answers for a line of business: one naming no line answers for every line. */
export const servesLine = (tag: Pick<DataElementTag, "linesOfBusiness">, line: string | null) =>
	!line || !tag.linesOfBusiness.length || tag.linesOfBusiness.some((l) => l.toLowerCase() === line.toLowerCase());

/** Every line of business the tags name, sorted. */
export function linesOfBusinessOf(tags: Pick<DataElementTag, "linesOfBusiness">[]): string[] {
	const out: string[] = [];
	for (const t of tags) for (const l of t.linesOfBusiness) if (!out.some((o) => o.toLowerCase() === l.toLowerCase())) out.push(l);
	return out.sort((a, b) => a.localeCompare(b));
}

/** One tag's answer to column (2): its uses, how the model uses it, and how its output is used. */
export function howUsedText(tag: Pick<DataElementTag, "uses" | "usage" | "outputUse" | "otherLabel">): string {
	const m = getMessage();
	const parts = [tag.uses.map((u) => m.NAIC_DATA_USE_LABELS[u] ?? u).join(", ")];
	if (tag.usage) parts.push(tag.usage);
	if (tag.outputUse) parts.push(m.NAIC_EXHIBIT_D_OUTPUT_USE(tag.outputUse));
	const text = parts.filter(Boolean).join(". ");
	return tag.otherLabel ? `${tag.otherLabel}: ${text}` : text;
}

/**
 * The Exhibit D grid for one line of business (null: every line): the 25
 * rows in the Supplement's order, each filled from the element tags of the
 * environment's datasets that are not retired, and the AI systems that rely
 * on the data. A row no tag answers is left blank, as the Supplement asks.
 */
export function buildExhibitD({ datasets, tags }: Pick<ProfileInputs, "datasets" | "tags">, lineOfBusiness: string | null, now: Date): ExhibitD {
	const live = new Map(datasets.filter((d) => d.status !== "retired").map((d) => [d.id, d]));
	const liveTags = tags.filter((t) => live.has(t.datasetId));
	const names = new Map<string, string>();
	for (const d of Array.from(live.values())) for (const s of d.systems) names.set(s.key, s.name);
	const allSystems = new Set<string>();
	const rows: ExhibitDRow[] = NAIC_ELEMENTS.map((element) => ({
		ref: elementRef(element),
		element,
		label: elementLabel(element),
		otherLabels: [],
		used: false,
		uses: [],
		howUsed: "",
		internalSources: [],
		vendors: [],
		datasets: [],
		systems: [],
	}));
	const howUsed = rows.map(() => [] as string[]);
	for (const tag of liveTags) {
		if (!servesLine(tag, lineOfBusiness)) continue;
		const d = live.get(tag.datasetId)!;
		const systems = systemsOfTag(tag, d).filter((k) => d.systems.some((s) => s.key === k));
		const i = elementRef(tag.element) - 1;
		const row = rows[i];
		row.used = true;
		row.uses = NAIC_USES.filter((u) => row.uses.includes(u) || tag.uses.includes(u));
		if (tag.otherLabel && !row.otherLabels.includes(tag.otherLabel)) row.otherLabels.push(tag.otherLabel);
		const how = howUsedText(tag);
		if (how && !howUsed[i].includes(how)) howUsed[i].push(how);
		if (tag.internalSource && !row.internalSources.includes(tag.internalSource)) row.internalSources.push(tag.internalSource);
		const vendor = tag.vendorName || tag.vendorKey || "";
		if (vendor && !row.vendors.some((v) => v.name === vendor)) row.vendors.push({ name: vendor, vendorKey: tag.vendorKey });
		if (!row.datasets.some((x) => x.id === d.id)) row.datasets.push({ id: d.id, name: d.name });
		for (const key of systems) {
			allSystems.add(key);
			if (!row.systems.some((s) => s.key === key)) row.systems.push({ key, name: names.get(key) ?? key });
		}
	}
	rows.forEach((row, i) => {
		row.howUsed = howUsed[i].join(" | ");
		row.systems.sort((a, b) => a.name.localeCompare(b.name));
	});
	return {
		lineOfBusiness,
		linesOfBusiness: linesOfBusinessOf(liveTags),
		generatedAt: now.toISOString(),
		systems: Array.from(allSystems)
			.map((key) => ({ key, name: names.get(key) ?? key }))
			.sort((a, b) => a.name.localeCompare(b.name)),
		rows,
	};
}

/** The `line` query parameter: null for every line, undefined when it is not a line of business. */
export function lineParam(params: URLSearchParams): string | null | undefined {
	const raw = params.get("line");
	if (raw === null || !raw.trim()) return null;
	const lines = parseLinesOfBusiness([raw]);
	return lines && lines.length === 1 ? lines[0] : undefined;
}
