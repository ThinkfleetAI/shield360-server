// SHIELD: dataset registry — the shapes, the vocabulary and the pure rules.
//
// A dataset is a data asset an AI system in the environment is trained,
// fine-tuned, evaluated or grounded on (or a prompt library it uses). The
// registry records what people declare about it: purpose, owner, provenance,
// license and legal basis, the data classes and sensitive-data kinds it holds
// (the classification catalog's vocabulary), the EU AI Act Art. 10(2)–(5)
// quality and bias examination, retention, and a version, hash or location
// reference. Never the data itself: no row, document, prompt or sample.
//
// Free text is kept short and scrubbed of credential-shaped strings before it
// is stored; a location loses any credentials and query string.
//
// Kept free of server imports so the screens can use it too.

import { AI_GUARD_KINDS } from "@/lib/platform/collector/ai-guard";
import { DATA_CLASSES, type DataClass } from "@/lib/platform/data-gateway/types";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { classOfKind, isDataClassKey, isKind, nodeId, parseNodeId } from "@/lib/platform/data-lineage/types";
import { NAIC_LIMITS, SENSITIVE_ATTRIBUTES, isSensitiveAttribute, type SensitiveAttribute } from "./naic";

/** What a dataset is used for. */
export const DATASET_PURPOSES = ["training", "fine_tuning", "evaluation", "rag", "prompt_library"] as const;
export type DatasetPurpose = (typeof DATASET_PURPOSES)[number];

/** How a dataset feeds the systems it is linked to: the edge drawn in the lineage. */
export const PURPOSE_USAGE: Readonly<Record<DatasetPurpose, DatasetUsage>> = Object.freeze({
	training: "trains",
	fine_tuning: "fine_tunes",
	evaluation: "evaluates",
	rag: "grounds",
	prompt_library: "prompts",
});
export const DATASET_USAGES = ["trains", "fine_tunes", "evaluates", "grounds", "prompts"] as const;
export type DatasetUsage = (typeof DATASET_USAGES)[number];

/** AI inventory asset types that are AI systems a dataset can feed; vendors and API keys are not. */
export const SYSTEM_ASSET_TYPES: ReadonlySet<string> = new Set(["tool", "model", "agent", "mcp_server", "application"]);

export const SOURCE_TYPES = ["internal", "vendor", "public", "user_generated", "synthetic", "other"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** GDPR Art. 6(1) bases, and "not applicable" for a dataset with no personal data. */
export const LEGAL_BASES = ["consent", "contract", "legal_obligation", "vital_interests", "public_task", "legitimate_interests", "not_applicable"] as const;
export type LegalBasis = (typeof LEGAL_BASES)[number];

export const DATASET_STATUSES = ["proposed", "approved", "retired"] as const;
export type DatasetStatus = (typeof DATASET_STATUSES)[number];

/**
 * The EU AI Act Art. 10 points a quality and bias examination answers:
 * relevance, representativeness, errors and completeness (10(3)); bias
 * examination (10(2)(f)) and its mitigation (10(2)(g)); data gaps (10(2)(h)).
 */
export const QUALITY_KEYS = ["relevance", "representativeness", "errors", "completeness", "bias", "biasMitigation", "gaps"] as const;
export type QualityKey = (typeof QUALITY_KEYS)[number];
export type QualityNotes = Partial<Record<QualityKey, string>>;
/** The points every examination must answer; data gaps may be "none". */
export const REQUIRED_QUALITY: readonly QualityKey[] = ["relevance", "representativeness", "errors", "completeness", "bias", "biasMitigation"];

export const DATASET_LIMITS = {
	name: 120,
	description: 500,
	origin: 300,
	collectionMethod: 300,
	license: 200,
	legalNotes: 500,
	qualityNote: 1000,
	preparation: 1000,
	retention: 300,
	version: 100,
	location: 500,
	listItems: 50,
	labels: 30,
	/** Datasets read for one environment. */
	perEnvironment: 1000,
	events: 200,
	exportRows: 1000,
} as const;

/** What makes a dataset governed: the items the controls check and the approval need. */
export const COMPLETENESS_ITEMS = ["owner", "provenance", "license", "legal_basis", "classification", "quality", "systems"] as const;
export type CompletenessItem = (typeof COMPLETENESS_ITEMS)[number];

export type DatasetSystemLink = { key: string; name: string };

export type Dataset = {
	id: string;
	name: string;
	purpose: DatasetPurpose;
	usage: DatasetUsage;
	description: string;
	ownerUserId: string | null;
	sourceType: SourceType;
	origin: string;
	collectionMethod: string;
	collectedFrom: string | null;
	collectedTo: string | null;
	license: string;
	legalBasis: LegalBasis | null;
	legalNotes: string;
	dataClasses: DataClass[];
	sensitiveKinds: string[];
	/** Derived: the dataset holds personal data (the pii class, or a kind of it). */
	personalData: boolean;
	specialCategories: boolean;
	quality: QualityNotes;
	preparation: string;
	qualityExaminedAt: string | null;
	retention: string;
	version: string;
	checksum: string;
	location: string;
	systems: DatasetSystemLink[];
	dictionaryTables: string[];
	lineageSources: string[];
	/** SHIELD: NAIC — third-party data about consumers. */
	externalConsumerData: boolean;
	/** SHIELD: NAIC — protected-class and medical attributes it holds. */
	sensitiveAttributes: SensitiveAttribute[];
	/** SHIELD: NAIC Exhibit B 3i — the privacy basis or notice. */
	privacyNotice: string;
	/** SHIELD: NAIC Exhibit B 3i — nonpublic personal information present; null until recorded. */
	npiPresent: boolean | null;
	status: DatasetStatus;
	proposedByUserId: string | null;
	approvedByUserId: string | null;
	approvedAt: string | null;
	retiredAt: string | null;
	createdAt: string;
	updatedAt: string;
	/** What the dataset still lacks to be governed. */
	missing: CompletenessItem[];
};

export type DatasetEvent = {
	id: string;
	action: DatasetAction | "create" | "update";
	fromStatus: DatasetStatus | null;
	toStatus: DatasetStatus;
	changed: string[];
	actorUserId: string | null;
	createdAt: string;
};

// ---------------------------------------------------------------- helpers

const has = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);
export const isPurpose = (v: unknown): v is DatasetPurpose => has(DATASET_PURPOSES, v);
export const isSourceType = (v: unknown): v is SourceType => has(SOURCE_TYPES, v);
export const isLegalBasis = (v: unknown): v is LegalBasis => has(LEGAL_BASES, v);
export const isDatasetStatus = (v: unknown): v is DatasetStatus => has(DATASET_STATUSES, v);

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_.$-]{0,127}$/;
const HASH = /^(?:sha256:)?([a-fA-F0-9]{64})$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether the dataset holds personal data: the pii class, or a kind that belongs to it. */
export function holdsPersonalData(dataClasses: readonly string[], kinds: readonly string[]): boolean {
	return dataClasses.includes("pii") || kinds.some((k) => classOfKind(k) === "pii");
}

/** The data classes a dataset's flows carry: its own classes and the class of each kind. */
export function classesOf(dataClasses: readonly DataClass[], kinds: readonly string[]): DataClass[] {
	return Array.from(new Set([...dataClasses, ...kinds.map(classOfKind).filter((c): c is DataClass => !!c)])).sort();
}

/**
 * A location reference with anything secret taken out: a URL keeps its
 * scheme, host and path (no user, password, query string or fragment); a
 * path or bucket name is kept as it is.
 */
export function safeLocation(value: string): string {
	const text = value.trim();
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text.split(/[?#]/)[0];
	try {
		const url = new URL(text);
		return `${url.protocol}//${url.host}${url.pathname}`;
	} catch {
		return text.replace(/\/\/[^/@]*@/, "//").split(/[?#]/)[0];
	}
}

/** What a dataset lacks to be governed, given what is recorded and whether its owner is still an active member. */
export function missingItems(
	d: Pick<Dataset, "ownerUserId" | "origin" | "collectionMethod" | "license" | "legalBasis" | "dataClasses" | "sensitiveKinds" | "quality" | "qualityExaminedAt" | "systems">,
	ownerActive: boolean
): CompletenessItem[] {
	const out: CompletenessItem[] = [];
	if (!d.ownerUserId || !ownerActive) out.push("owner");
	if (!d.origin.trim() || !d.collectionMethod.trim()) out.push("provenance");
	if (!d.license.trim()) out.push("license");
	// A dataset holding personal data needs its legal basis; one without may say "not applicable".
	if (!d.legalBasis || (d.legalBasis === "not_applicable" && holdsPersonalData(d.dataClasses, d.sensitiveKinds))) out.push("legal_basis");
	if (!d.dataClasses.length) out.push("classification");
	if (!d.qualityExaminedAt || REQUIRED_QUALITY.some((k) => !(d.quality[k] ?? "").trim())) out.push("quality");
	if (!d.systems.length) out.push("systems");
	return out;
}

/** Quality notes as stored: only the known points, as text. */
export function storedQuality(value: unknown): QualityNotes {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const out: QualityNotes = {};
	for (const k of QUALITY_KEYS) {
		const v = (value as Record<string, unknown>)[k];
		if (typeof v === "string" && v.trim()) out[k] = v;
	}
	return out;
}

// ---------------------------------------------------------------- input

/** The fields a request may set. Status, approval and who did what are the server's. */
export type DatasetInput = {
	name: string;
	purpose: DatasetPurpose;
	description: string;
	ownerUserId: string | null;
	sourceType: SourceType;
	origin: string;
	collectionMethod: string;
	collectedFrom: Date | null;
	collectedTo: Date | null;
	license: string;
	legalBasis: LegalBasis | null;
	legalNotes: string;
	dataClasses: DataClass[];
	sensitiveKinds: string[];
	specialCategories: boolean;
	quality: QualityNotes;
	preparation: string;
	qualityExaminedAt: Date | null;
	retention: string;
	version: string;
	checksum: string;
	location: string;
	systemKeys: string[];
	dictionaryTables: string[];
	lineageSources: string[];
	externalConsumerData: boolean;
	sensitiveAttributes: SensitiveAttribute[];
	privacyNotice: string;
	npiPresent: boolean | null;
};

export type DatasetField = keyof DatasetInput | "body";
export type InputResult<T> = { ok: true; value: T } | { ok: false; field: DatasetField };

/** Fields whose change on an approved dataset proposes it again: everything but the description. */
export const GOVERNED_FIELDS: readonly (keyof DatasetInput)[] = [
	"name",
	"purpose",
	"ownerUserId",
	"sourceType",
	"origin",
	"collectionMethod",
	"collectedFrom",
	"collectedTo",
	"license",
	"legalBasis",
	"legalNotes",
	"dataClasses",
	"sensitiveKinds",
	"specialCategories",
	"quality",
	"preparation",
	"qualityExaminedAt",
	"retention",
	"version",
	"checksum",
	"location",
	"systemKeys",
	"dictionaryTables",
	"lineageSources",
	"externalConsumerData",
	"sensitiveAttributes",
	"privacyNotice",
	"npiPresent",
];

/** Free text of a dataset: what a person export searches and erasure clears. */
export const FREE_TEXT_FIELDS = ["description", "origin", "collectionMethod", "license", "legalNotes", "preparation", "retention", "privacyNotice"] as const;

const DEFAULTS: DatasetInput = {
	name: "",
	purpose: "training",
	description: "",
	ownerUserId: null,
	sourceType: "internal",
	origin: "",
	collectionMethod: "",
	collectedFrom: null,
	collectedTo: null,
	license: "",
	legalBasis: null,
	legalNotes: "",
	dataClasses: [],
	sensitiveKinds: [],
	specialCategories: false,
	quality: {},
	preparation: "",
	qualityExaminedAt: null,
	retention: "",
	version: "",
	checksum: "",
	location: "",
	systemKeys: [],
	dictionaryTables: [],
	lineageSources: [],
	externalConsumerData: false,
	sensitiveAttributes: [],
	privacyNotice: "",
	npiPresent: null,
};

/** Removes credential-shaped strings from free text before it is stored; the server passes its redactor in. */
export type Scrub = (text: string) => string;

function text(raw: unknown, max: number, scrub: Scrub): string | undefined {
	if (typeof raw !== "string" || raw.length > max * 4) return undefined;
	return scrub(raw.trim()).slice(0, max);
}

function day(raw: unknown, now: Date, allowFuture: boolean): Date | null | undefined {
	if (raw === null || raw === "") return null;
	if (typeof raw !== "string" || !DAY.test(raw)) return undefined;
	const d = new Date(`${raw}T00:00:00.000Z`);
	if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return undefined;
	if (!allowFuture && d.getTime() > now.getTime() + 86_400_000) return undefined;
	return d;
}

function list(raw: unknown, max: number, ok: (v: string) => boolean): string[] | undefined {
	if (!Array.isArray(raw) || raw.length > max) return undefined;
	const out: string[] = [];
	for (const v of raw) {
		if (typeof v !== "string") return undefined;
		const t = v.trim();
		if (!ok(t)) return undefined;
		if (!out.includes(t)) out.push(t);
	}
	return out;
}

/**
 * A dataset's fields from a request body. `base` is the dataset as it is (an
 * update) or the defaults (a new one); a field not given keeps its value.
 * Anything else in the body — an environment, a status, an approver — is
 * ignored: those are the server's. Returns the first field refused.
 */
export function parseDatasetInput(body: unknown, scrub: Scrub, now: Date, base: DatasetInput = DEFAULTS): InputResult<DatasetInput> {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body" };
	const raw = body as Record<string, unknown>;
	const out: DatasetInput = { ...base, quality: { ...base.quality } };
	const L = DATASET_LIMITS;
	const fail = (field: DatasetField): InputResult<DatasetInput> => ({ ok: false, field });

	if (raw.name !== undefined) {
		const v = text(raw.name, L.name, scrub);
		if (!v) return fail("name");
		out.name = v;
	}
	if (!out.name) return fail("name");
	if (raw.purpose !== undefined) {
		if (!isPurpose(raw.purpose)) return fail("purpose");
		out.purpose = raw.purpose;
	}
	if (raw.sourceType !== undefined) {
		if (!isSourceType(raw.sourceType)) return fail("sourceType");
		out.sourceType = raw.sourceType;
	}
	if (raw.ownerUserId !== undefined) {
		if (raw.ownerUserId === null || raw.ownerUserId === "") out.ownerUserId = null;
		else if (typeof raw.ownerUserId === "string" && USER_ID.test(raw.ownerUserId)) out.ownerUserId = raw.ownerUserId;
		else return fail("ownerUserId");
	}
	const texts: [keyof DatasetInput & ("description" | "origin" | "collectionMethod" | "license" | "legalNotes" | "preparation" | "retention" | "version"), number][] = [
		["description", L.description],
		["origin", L.origin],
		["collectionMethod", L.collectionMethod],
		["license", L.license],
		["legalNotes", L.legalNotes],
		["preparation", L.preparation],
		["retention", L.retention],
		["version", L.version],
	];
	for (const [field, max] of texts) {
		if (raw[field] === undefined) continue;
		const v = text(raw[field], max, scrub);
		if (v === undefined) return fail(field);
		out[field] = v;
	}
	// A URL in the origin keeps only where it points.
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(out.origin)) out.origin = safeLocation(out.origin);
	if (raw.location !== undefined) {
		const v = text(raw.location, L.location, scrub);
		if (v === undefined) return fail("location");
		out.location = safeLocation(v);
	}
	if (raw.checksum !== undefined) {
		if (raw.checksum === null || raw.checksum === "") out.checksum = "";
		else {
			const m = typeof raw.checksum === "string" ? HASH.exec(raw.checksum.trim()) : null;
			if (!m) return fail("checksum");
			out.checksum = m[1].toLowerCase();
		}
	}
	if (raw.legalBasis !== undefined) {
		if (raw.legalBasis === null || raw.legalBasis === "") out.legalBasis = null;
		else if (isLegalBasis(raw.legalBasis)) out.legalBasis = raw.legalBasis;
		else return fail("legalBasis");
	}
	if (raw.collectedFrom !== undefined) {
		const v = day(raw.collectedFrom, now, false);
		if (v === undefined) return fail("collectedFrom");
		out.collectedFrom = v;
	}
	if (raw.collectedTo !== undefined) {
		const v = day(raw.collectedTo, now, true);
		if (v === undefined) return fail("collectedTo");
		out.collectedTo = v;
	}
	if (out.collectedFrom && out.collectedTo && out.collectedFrom > out.collectedTo) return fail("collectedTo");
	if (raw.qualityExaminedAt !== undefined) {
		const v = day(raw.qualityExaminedAt, now, false);
		if (v === undefined) return fail("qualityExaminedAt");
		out.qualityExaminedAt = v;
	}
	if (raw.specialCategories !== undefined) {
		if (typeof raw.specialCategories !== "boolean") return fail("specialCategories");
		out.specialCategories = raw.specialCategories;
	}
	if (raw.dataClasses !== undefined) {
		const v = list(raw.dataClasses, DATA_CLASSES.length, isDataClassKey);
		if (!v) return fail("dataClasses");
		out.dataClasses = v as DataClass[];
	}
	if (raw.sensitiveKinds !== undefined) {
		const v = list(raw.sensitiveKinds, L.labels, (k) => isKind(k) && ((AI_GUARD_KINDS as readonly string[]).includes(k) || !isDataClassKey(k)));
		if (!v) return fail("sensitiveKinds");
		out.sensitiveKinds = v;
	}
	if (raw.quality !== undefined) {
		if (!raw.quality || typeof raw.quality !== "object" || Array.isArray(raw.quality)) return fail("quality");
		const q = raw.quality as Record<string, unknown>;
		for (const k of QUALITY_KEYS) {
			if (q[k] === undefined) continue;
			const v = text(q[k], L.qualityNote, scrub);
			if (v === undefined) return fail("quality");
			if (v) out.quality[k] = v;
			else delete out.quality[k];
		}
	}
	if (raw.systemKeys !== undefined) {
		const v = list(raw.systemKeys, L.listItems, isAssetKey);
		if (!v) return fail("systemKeys");
		out.systemKeys = v;
	}
	if (raw.dictionaryTables !== undefined) {
		const v = list(raw.dictionaryTables, L.listItems, (t) => TABLE_NAME.test(t));
		if (!v) return fail("dictionaryTables");
		out.dictionaryTables = v;
	}
	if (raw.lineageSources !== undefined) {
		const v = list(raw.lineageSources, L.listItems, (s) => !!parseNodeId(s));
		if (!v) return fail("lineageSources");
		out.lineageSources = v.map((s) => nodeId(parseNodeId(s)!));
	}
	if (raw.externalConsumerData !== undefined) {
		if (typeof raw.externalConsumerData !== "boolean") return fail("externalConsumerData");
		out.externalConsumerData = raw.externalConsumerData;
	}
	if (raw.sensitiveAttributes !== undefined) {
		const v = list(raw.sensitiveAttributes, SENSITIVE_ATTRIBUTES.length, isSensitiveAttribute);
		if (!v) return fail("sensitiveAttributes");
		out.sensitiveAttributes = SENSITIVE_ATTRIBUTES.filter((a) => v.includes(a));
	}
	if (raw.privacyNotice !== undefined) {
		const v = text(raw.privacyNotice, NAIC_LIMITS.privacyNotice, scrub);
		if (v === undefined) return fail("privacyNotice");
		out.privacyNotice = v;
	}
	if (raw.npiPresent !== undefined) {
		if (raw.npiPresent !== null && typeof raw.npiPresent !== "boolean") return fail("npiPresent");
		out.npiPresent = raw.npiPresent;
	}
	return { ok: true, value: out };
}

/** The names of the fields that differ between two inputs. */
export function changedFields(before: DatasetInput, after: DatasetInput): (keyof DatasetInput)[] {
	const norm = (v: unknown) => (v instanceof Date ? v.toISOString() : Array.isArray(v) ? [...v].sort() : v);
	return (Object.keys(after) as (keyof DatasetInput)[]).filter((k) => JSON.stringify(norm(before[k])) !== JSON.stringify(norm(after[k])));
}

// ---------------------------------------------------------------- the workflow

//   (create)  ─────────→ proposed   (data_gateway.manage)
//   proposed ─approve→   approved   (data_gateway.manage, never the proposer; complete)
//   proposed, approved ─retire→ retired (data_gateway.manage)
//   retired  ─reopen→    proposed   (data_gateway.manage; the reopener proposes it)
//   approved ─(a governed field changes)→ proposed (the editor proposes it)
//
// Separation of duties follows AI intake and transports: nobody approves a
// dataset they proposed.

export const DATASET_ACTIONS = ["approve", "retire", "reopen"] as const;
export type DatasetAction = (typeof DATASET_ACTIONS)[number];
export const isDatasetAction = (v: unknown): v is DatasetAction => has(DATASET_ACTIONS, v);

const TRANSITIONS: Record<DatasetAction, { from: readonly DatasetStatus[]; to: DatasetStatus }> = {
	approve: { from: ["proposed"], to: "approved" },
	retire: { from: ["proposed", "approved"], to: "retired" },
	reopen: { from: ["retired"], to: "proposed" },
};

export type StepRefusal = { reason: "status" | "self_approval" | "incomplete"; missing?: CompletenessItem[] };

/** Whether `actorUserId` may take `action` on a dataset in this state; null when they may. */
export function stepRefusal(action: DatasetAction, state: { status: DatasetStatus; proposedByUserId: string | null; missing: CompletenessItem[] }, actorUserId: string | null): StepRefusal | null {
	if (!TRANSITIONS[action].from.includes(state.status)) return { reason: "status" };
	if (action === "approve") {
		if (!actorUserId || actorUserId === state.proposedByUserId) return { reason: "self_approval" };
		if (state.missing.length) return { reason: "incomplete", missing: state.missing };
	}
	return null;
}

export const nextStatus = (action: DatasetAction): DatasetStatus => TRANSITIONS[action].to;

/** The steps open to this actor, in workflow order. */
export function nextActions(state: { status: DatasetStatus; proposedByUserId: string | null; missing: CompletenessItem[] }, actorUserId: string | null, canManage: boolean): DatasetAction[] {
	if (!canManage) return [];
	return DATASET_ACTIONS.filter((a) => !stepRefusal(a, state, actorUserId));
}

// ---------------------------------------------------------------- filters

export type DatasetFilters = { status?: DatasetStatus; purpose?: DatasetPurpose; system?: string; owner?: "unassigned" | string; incomplete?: boolean; q?: string };

export function parseDatasetFilters(params: URLSearchParams): DatasetFilters {
	const out: DatasetFilters = {};
	const status = params.get("status");
	if (isDatasetStatus(status)) out.status = status;
	const purpose = params.get("purpose");
	if (isPurpose(purpose)) out.purpose = purpose;
	const system = params.get("system");
	if (system && isAssetKey(system)) out.system = system;
	const owner = params.get("owner");
	if (owner === "unassigned" || (owner && USER_ID.test(owner))) out.owner = owner;
	if (params.get("incomplete") === "1") out.incomplete = true;
	const q = params.get("q")?.trim();
	if (q) out.q = q.slice(0, 100).toLowerCase();
	return out;
}

export function filterDatasets(rows: Dataset[], f: DatasetFilters): Dataset[] {
	return rows.filter(
		(d) =>
			(!f.status || d.status === f.status) &&
			(!f.purpose || d.purpose === f.purpose) &&
			(!f.system || d.systems.some((s) => s.key === f.system)) &&
			(!f.owner || (f.owner === "unassigned" ? !d.ownerUserId : d.ownerUserId === f.owner)) &&
			(!f.incomplete || d.missing.length > 0) &&
			(!f.q || d.name.toLowerCase().includes(f.q) || d.version.toLowerCase().includes(f.q))
	);
}

export type DatasetSummary = { total: number; proposed: number; approved: number; retired: number; incomplete: number; linkedSystems: number; personalData: number };

export function summariseDatasets(rows: Dataset[]): DatasetSummary {
	const live = rows.filter((d) => d.status !== "retired");
	return {
		total: rows.length,
		proposed: rows.filter((d) => d.status === "proposed").length,
		approved: rows.filter((d) => d.status === "approved").length,
		retired: rows.filter((d) => d.status === "retired").length,
		incomplete: live.filter((d) => d.missing.length > 0).length,
		linkedSystems: new Set(live.flatMap((d) => d.systems.map((s) => s.key))).size,
		personalData: live.filter((d) => d.personalData).length,
	};
}

/** Whether a dataset corresponds to a lineage source or dictionary table already. */
export function coversSource(d: Pick<Dataset, "dictionaryTables" | "lineageSources">, sourceId: string): boolean {
	if (d.lineageSources.includes(sourceId)) return true;
	const ref = parseNodeId(sourceId);
	return !!ref && ref.type === "dataset" && d.dictionaryTables.includes(ref.name);
}
