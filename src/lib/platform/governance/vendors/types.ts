// SHIELD: third-party vendor oversight — the shapes, the vocabularies and the
// input rules. Client-safe: no server imports.
//
// A vendor is keyed by the AI inventory's vendor key ("vendor:openai"), so a
// vendor Shield360 sees in AI traffic and the record about it are one vendor.
// A vendor that never appears in traffic (a data provider, an actuarial,
// claims, MGA or audit firm) is added by hand and keyed the same way, from its
// name. Documents are references (name, location, date); Shield360 keeps no
// files. Free text is kept short and scrubbed of credential-shaped strings by
// the server before it is stored.

import { vendorKey as inventoryVendorKey } from "@/lib/platform/governance/inventory/keys";
import { safeLocation } from "@/lib/platform/datasets/types";

export const VENDOR_CATEGORIES = ["ai_provider", "data_provider", "professional_services", "other"] as const;
export type VendorCategory = (typeof VENDOR_CATEGORIES)[number];

/** The third-party professional providers NAIC names: actuarial, claim, MGA, audit, and others. */
export const PROFESSIONAL_SERVICES = ["actuarial", "claims", "mga", "audit", "other"] as const;
export type ProfessionalService = (typeof PROFESSIONAL_SERVICES)[number];

export const VENDOR_STATUSES = ["active", "exempt", "offboarded"] as const;
export type VendorStatus = (typeof VENDOR_STATUSES)[number];

export const VENDOR_ORIGINS = ["inventory", "manual"] as const;
export type VendorOrigin = (typeof VENDOR_ORIGINS)[number];

export const QUESTIONNAIRE_RESULTS = ["satisfactory", "conditional", "unsatisfactory"] as const;
export type QuestionnaireResult = (typeof QUESTIONNAIRE_RESULTS)[number];

export const ASSURANCE_TYPES = ["soc2_type2", "soc2_type1", "soc1", "iso27001", "iso42001", "other"] as const;
export type AssuranceType = (typeof ASSURANCE_TYPES)[number];

export const VENDOR_SYSTEM_ROLES = ["supplies", "operates"] as const;
export type VendorSystemRole = (typeof VENDOR_SYSTEM_ROLES)[number];

export const DOCUMENT_KINDS = ["contract", "questionnaire", "assurance_report", "model_documentation", "validation_evidence", "insurance", "other"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const VENDOR_RISK_RATINGS = ["low", "medium", "high"] as const;
export type VendorRiskRating = (typeof VENDOR_RISK_RATINGS)[number];

/**
 * The checks a vendor procurement standard may require. The first seven are
 * due diligence; the rest are contract terms.
 */
export const VENDOR_REQUIREMENTS = [
	"questionnaire",
	"assurance_report",
	"model_documentation",
	"validation_evidence",
	"insurance",
	"risk_rated",
	"review_current",
	"contract_current",
	"audit_rights",
	"regulatory_cooperation",
	"data_use_restrictions",
	"model_change_notice",
	"subcontractors",
] as const;
export type VendorRequirement = (typeof VENDOR_REQUIREMENTS)[number];

export const DUE_DILIGENCE_REQUIREMENTS: readonly VendorRequirement[] = [
	"questionnaire",
	"assurance_report",
	"model_documentation",
	"validation_evidence",
	"insurance",
	"risk_rated",
	"review_current",
];

/** The contract terms the controls check on every vendor in scope, whatever the standard requires. */
export const AUDIT_AND_COOPERATION_TERMS = ["audit_rights", "regulatory_cooperation"] as const satisfies readonly VendorRequirement[];

/** Requirements that apply only to a vendor that provides AI, or supplies or operates an AI system. */
export const AI_ONLY_REQUIREMENTS: readonly VendorRequirement[] = ["model_documentation", "validation_evidence", "model_change_notice"];

/** What a vendor is checked against while the organisation has adopted no standard. */
export const DEFAULT_REQUIREMENTS: readonly VendorRequirement[] = ["questionnaire", "assurance_report", "risk_rated", "review_current", "audit_rights", "regulatory_cooperation"];

export const STANDARD_STATUSES = ["draft", "approved"] as const;
export type StandardStatus = (typeof STANDARD_STATUSES)[number];

export const VENDOR_LIMITS = {
	name: 120,
	services: 2000,
	reason: 1000,
	owner: 200,
	subcontractors: 2000,
	insurance: 500,
	systems: 100,
	assetKey: 256,
	findings: 50,
	documents: 30,
	reports: 10,
	docName: 200,
	docLocation: 1000,
	cadenceMinMonths: 1,
	cadenceMaxMonths: 60,
	defaultCadenceMonths: 12,
	standardSummary: 4000,
	questionnaireMinMonths: 1,
	questionnaireMaxMonths: 60,
	expiringMinDays: 1,
	expiringMaxDays: 365,
	listRows: 2000,
	exportRows: 5000,
	search: 100,
} as const;

/** One AI system or model a vendor supplies or operates, with what Exhibit C item 6 asks about it. */
export type VendorSystem = {
	assetKey: string;
	role: VendorSystemRole;
	/** Bought from the vendor (rather than licensed as a service or built in house); null: not recorded. */
	purchased: boolean | null;
	/** Developed specifically for the organisation. */
	builtForCompany: boolean | null;
	/** The organisation can modify it as needed. */
	modifiable: boolean | null;
};

export type AssuranceReport = {
	type: AssuranceType;
	periodStart: string | null;
	periodEnd: string | null;
	/** When the report stops being current; when not given, twelve months after the period ends. */
	expiresAt: string | null;
};

export type VendorDocument = { kind: DocumentKind; name: string; location: string; date: string | null };

/** One vendor oversight record as the screens, routes and exports carry it. Dates are days, "YYYY-MM-DD". */
export type Vendor = {
	id: string;
	vendorKey: string;
	name: string;
	origin: VendorOrigin;
	category: VendorCategory;
	professionalService: ProfessionalService | "";
	material: boolean;
	status: VendorStatus;
	statusReason: string;
	services: string;
	relationshipOwner: string;
	systems: VendorSystem[];
	assetKeys: string[];
	contractStart: string | null;
	contractEnd: string | null;
	renewalDate: string | null;
	autoRenews: boolean;
	auditRights: boolean | null;
	regulatoryCooperation: boolean | null;
	dataUseRestrictions: boolean | null;
	modelChangeNotice: boolean | null;
	subcontractorsDisclosed: boolean | null;
	subcontractors: string;
	questionnaireDate: string | null;
	questionnaireResult: QuestionnaireResult | null;
	assuranceReports: AssuranceReport[];
	modelDocsReceivedAt: string | null;
	validationEvidenceAt: string | null;
	insuranceCoverage: string;
	insuranceExpiresAt: string | null;
	riskRating: VendorRiskRating | null;
	riskReason: string;
	reviewCadenceMonths: number;
	lastReviewedAt: string | null;
	nextReviewAt: string | null;
	findingIds: string[];
	documents: VendorDocument[];
	createdByUserId: string | null;
	updatedByUserId: string | null;
	createdAt: string;
	updatedAt: string;
};

/** The fields a person sets; the rest are the server's. */
export const VENDOR_FIELDS = [
	"name",
	"category",
	"professionalService",
	"material",
	"status",
	"statusReason",
	"services",
	"relationshipOwner",
	"systems",
	"contractStart",
	"contractEnd",
	"renewalDate",
	"autoRenews",
	"auditRights",
	"regulatoryCooperation",
	"dataUseRestrictions",
	"modelChangeNotice",
	"subcontractorsDisclosed",
	"subcontractors",
	"questionnaireDate",
	"questionnaireResult",
	"assuranceReports",
	"modelDocsReceivedAt",
	"validationEvidenceAt",
	"insuranceCoverage",
	"insuranceExpiresAt",
	"riskRating",
	"riskReason",
	"reviewCadenceMonths",
	"lastReviewedAt",
	"findingIds",
	"documents",
] as const;
export type VendorField = (typeof VENDOR_FIELDS)[number];
export type VendorInput = Pick<Vendor, VendorField>;

/** A version of the organisation's vendor procurement standard. */
export type ProcurementStandard = {
	id: string;
	version: number;
	status: StandardStatus;
	requirements: VendorRequirement[];
	materialOnly: boolean;
	questionnaireMaxAgeMonths: number;
	expiringWithinDays: number;
	summary: string;
	documentName: string;
	documentLocation: string;
	effectiveDate: string | null;
	draftedByUserId: string | null;
	approvedByUserId: string | null;
	approvedAt: string | null;
	createdAt: string;
	updatedAt: string;
};

export const STANDARD_FIELDS = ["requirements", "materialOnly", "questionnaireMaxAgeMonths", "expiringWithinDays", "summary", "documentName", "documentLocation", "effectiveDate"] as const;
export type StandardField = (typeof STANDARD_FIELDS)[number];
export type StandardInput = Pick<ProcurementStandard, StandardField>;

/** What a vendor is measured against: the standard in force, or the default baseline when none is (version null). */
export type StandardInForce = Pick<ProcurementStandard, "requirements" | "materialOnly" | "questionnaireMaxAgeMonths" | "expiringWithinDays" | "effectiveDate"> & {
	version: number | null;
};

export const DEFAULT_STANDARD: StandardInForce = {
	version: null,
	requirements: [...DEFAULT_REQUIREMENTS],
	materialOnly: false,
	questionnaireMaxAgeMonths: 12,
	expiringWithinDays: 60,
	effectiveDate: null,
};

export const STANDARD_DEFAULT_INPUT: StandardInput = {
	requirements: [...DEFAULT_REQUIREMENTS],
	materialOnly: false,
	questionnaireMaxAgeMonths: 12,
	expiringWithinDays: 60,
	summary: "",
	documentName: "",
	documentLocation: "",
	effectiveDate: null,
};

export const VENDOR_DEFAULTS: VendorInput = {
	name: "",
	category: "other",
	professionalService: "",
	material: false,
	status: "active",
	statusReason: "",
	services: "",
	relationshipOwner: "",
	systems: [],
	contractStart: null,
	contractEnd: null,
	renewalDate: null,
	autoRenews: false,
	auditRights: null,
	regulatoryCooperation: null,
	dataUseRestrictions: null,
	modelChangeNotice: null,
	subcontractorsDisclosed: null,
	subcontractors: "",
	questionnaireDate: null,
	questionnaireResult: null,
	assuranceReports: [],
	modelDocsReceivedAt: null,
	validationEvidenceAt: null,
	insuranceCoverage: "",
	insuranceExpiresAt: null,
	riskRating: null,
	riskReason: "",
	reviewCadenceMonths: VENDOR_LIMITS.defaultCadenceMonths,
	lastReviewedAt: null,
	findingIds: [],
	documents: [],
};

// ---------------------------------------------------------------- days

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The UTC day of a moment, "YYYY-MM-DD". */
export const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

/** A day plus whole months, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(day: string, months: number): string {
	const [y, m, d] = day.split("-").map(Number);
	const target = new Date(Date.UTC(y, m - 1 + months, 1));
	const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
	target.setUTCDate(Math.min(d, last));
	return dayOf(target);
}

export function addDays(day: string, days: number): string {
	return dayOf(new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000));
}

/** When the next review is due: the last review plus the cadence; null before the first review. */
export const nextReviewOf = (lastReviewedAt: string | null, cadenceMonths: number): string | null =>
	lastReviewedAt ? addMonths(lastReviewedAt, cadenceMonths) : null;

/** The inventory key for a vendor added by hand, from its name: "Milliman, Inc." → "vendor:millimaninc". */
export function manualVendorKey(name: string): string | null {
	const key = inventoryVendorKey(name);
	return isVendorKey(key) ? key : null;
}

export const isVendorKey = (value: unknown): value is string => typeof value === "string" && /^vendor:[a-z0-9]{1,100}$/.test(value);

/** Record ids are cuids: letters and digits. */
export const isVendorId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9]{8,64}$/i.test(value);

/** An AI inventory key: "model:pricing-glm-v3", "otel:claims-triage". */
export const isAssetKey = (value: unknown): value is string =>
	typeof value === "string" && value.length <= VENDOR_LIMITS.assetKey && /^[a-z_]+:[^\s]+$/.test(value) && !/[\u0000-\u001f]/.test(value);

// ---------------------------------------------------------------- input

/** Removes credential-shaped strings from free text; the server passes its redactor in. */
export type Scrub = (text: string) => string;

const oneOf = <T extends string>(values: readonly T[], raw: unknown): raw is T => typeof raw === "string" && (values as readonly string[]).includes(raw);

function text(raw: unknown, max: number, scrub: Scrub): string | undefined {
	if (typeof raw !== "string" || raw.length > max * 4) return undefined;
	return scrub(raw.trim()).slice(0, max);
}

function day(raw: unknown): string | null | undefined {
	if (raw === null || raw === "") return null;
	if (typeof raw !== "string" || !DAY.test(raw)) return undefined;
	const d = new Date(`${raw}T00:00:00.000Z`);
	if (!Number.isFinite(d.getTime()) || dayOf(d) !== raw) return undefined;
	return raw;
}

function triState(raw: unknown): boolean | null | undefined {
	if (raw === null) return null;
	return typeof raw === "boolean" ? raw : undefined;
}

function int(raw: unknown, min: number, max: number): number | undefined {
	return typeof raw === "number" && Number.isInteger(raw) && raw >= min && raw <= max ? raw : undefined;
}

function systems(raw: unknown): VendorSystem[] | undefined {
	if (!Array.isArray(raw) || raw.length > VENDOR_LIMITS.systems) return undefined;
	const out: VendorSystem[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
		const s = item as Record<string, unknown>;
		if (!isAssetKey(s.assetKey)) return undefined;
		const role = s.role === undefined ? "supplies" : s.role;
		if (!oneOf(VENDOR_SYSTEM_ROLES, role)) return undefined;
		const flags = [s.purchased ?? null, s.builtForCompany ?? null, s.modifiable ?? null].map(triState);
		if (flags.some((f) => f === undefined)) return undefined;
		if (out.some((o) => o.assetKey === s.assetKey)) continue;
		out.push({ assetKey: s.assetKey, role, purchased: flags[0]!, builtForCompany: flags[1]!, modifiable: flags[2]! });
	}
	return out;
}

function reports(raw: unknown): AssuranceReport[] | undefined {
	if (!Array.isArray(raw) || raw.length > VENDOR_LIMITS.reports) return undefined;
	const out: AssuranceReport[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
		const r = item as Record<string, unknown>;
		if (!oneOf(ASSURANCE_TYPES, r.type)) return undefined;
		const [periodStart, periodEnd, expiresAt] = [r.periodStart ?? null, r.periodEnd ?? null, r.expiresAt ?? null].map(day);
		if (periodStart === undefined || periodEnd === undefined || expiresAt === undefined) return undefined;
		if (periodStart && periodEnd && periodStart > periodEnd) return undefined;
		out.push({ type: r.type, periodStart, periodEnd, expiresAt });
	}
	return out;
}

function documents(raw: unknown, scrub: Scrub): VendorDocument[] | undefined {
	if (!Array.isArray(raw) || raw.length > VENDOR_LIMITS.documents) return undefined;
	const out: VendorDocument[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
		const d = item as Record<string, unknown>;
		if (!oneOf(DOCUMENT_KINDS, d.kind)) return undefined;
		const name = text(d.name, VENDOR_LIMITS.docName, scrub);
		const location = d.location === undefined ? "" : text(d.location, VENDOR_LIMITS.docLocation, scrub);
		const date = day(d.date ?? null);
		if (!name || location === undefined || date === undefined) return undefined;
		out.push({ kind: d.kind, name, location: safeLocation(location), date });
	}
	return out;
}

function findingIds(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw) || raw.length > VENDOR_LIMITS.findings) return undefined;
	if (!raw.every(isVendorId)) return undefined;
	return Array.from(new Set(raw as string[]));
}

type Parser = (raw: unknown, scrub: Scrub) => unknown;

const PARSERS: Record<VendorField, Parser> = {
	name: (raw, scrub) => {
		const v = text(raw, VENDOR_LIMITS.name, scrub);
		return v ? v : undefined;
	},
	category: (raw) => (oneOf(VENDOR_CATEGORIES, raw) ? raw : undefined),
	professionalService: (raw) => (raw === "" || oneOf(PROFESSIONAL_SERVICES, raw) ? raw : undefined),
	material: (raw) => (typeof raw === "boolean" ? raw : undefined),
	status: (raw) => (oneOf(VENDOR_STATUSES, raw) ? raw : undefined),
	statusReason: (raw, scrub) => text(raw, VENDOR_LIMITS.reason, scrub),
	services: (raw, scrub) => text(raw, VENDOR_LIMITS.services, scrub),
	relationshipOwner: (raw, scrub) => text(raw, VENDOR_LIMITS.owner, scrub),
	systems: (raw) => systems(raw),
	contractStart: day,
	contractEnd: day,
	renewalDate: day,
	autoRenews: (raw) => (typeof raw === "boolean" ? raw : undefined),
	auditRights: triState,
	regulatoryCooperation: triState,
	dataUseRestrictions: triState,
	modelChangeNotice: triState,
	subcontractorsDisclosed: triState,
	subcontractors: (raw, scrub) => text(raw, VENDOR_LIMITS.subcontractors, scrub),
	questionnaireDate: day,
	questionnaireResult: (raw) => (raw === null || oneOf(QUESTIONNAIRE_RESULTS, raw) ? raw : undefined),
	assuranceReports: (raw) => reports(raw),
	modelDocsReceivedAt: day,
	validationEvidenceAt: day,
	insuranceCoverage: (raw, scrub) => text(raw, VENDOR_LIMITS.insurance, scrub),
	insuranceExpiresAt: day,
	riskRating: (raw) => (raw === null || oneOf(VENDOR_RISK_RATINGS, raw) ? raw : undefined),
	riskReason: (raw, scrub) => text(raw, VENDOR_LIMITS.reason, scrub),
	reviewCadenceMonths: (raw) => int(raw, VENDOR_LIMITS.cadenceMinMonths, VENDOR_LIMITS.cadenceMaxMonths),
	lastReviewedAt: day,
	findingIds: (raw) => findingIds(raw),
	documents: (raw, scrub) => documents(raw, scrub),
};

export type ParseResult<T> = { ok: true; value: T; changed: string[] } | { ok: false; field: string };

/**
 * A vendor's fields from a request body. `base` is the record as it is (an
 * update) or the defaults (a new one); a field not given keeps its value.
 * Anything else in the body (an environment, an id, a key, who changed it)
 * is ignored: those are the server's. Returns the first field refused.
 */
export function parseVendorInput(body: unknown, scrub: Scrub, base: VendorInput = VENDOR_DEFAULTS): ParseResult<VendorInput> {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body" };
	const raw = body as Record<string, unknown>;
	const out: VendorInput = { ...base };
	const changed: string[] = [];
	for (const field of VENDOR_FIELDS) {
		if (!(field in raw)) continue;
		const value = PARSERS[field](raw[field], scrub);
		if (value === undefined) return { ok: false, field };
		if (JSON.stringify(value) !== JSON.stringify(base[field])) changed.push(field);
		(out as Record<string, unknown>)[field] = value;
	}
	if (!out.name) return { ok: false, field: "name" };
	// A professional service is said only of a professional service provider.
	if (out.category !== "professional_services") out.professionalService = "";
	if (out.contractStart && out.contractEnd && out.contractStart > out.contractEnd) return { ok: false, field: "contractEnd" };
	return { ok: true, value: out, changed };
}

/** A standard draft's fields from a request body, as parseVendorInput does. */
export function parseStandardInput(body: unknown, scrub: Scrub, base: StandardInput = STANDARD_DEFAULT_INPUT): ParseResult<StandardInput> {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body" };
	const raw = body as Record<string, unknown>;
	const out: StandardInput = { ...base };
	const changed: string[] = [];
	const set = <K extends StandardField>(field: K, value: StandardInput[K] | undefined): boolean => {
		if (value === undefined) return false;
		if (JSON.stringify(value) !== JSON.stringify(base[field])) changed.push(field);
		out[field] = value;
		return true;
	};
	if ("requirements" in raw) {
		const list = raw.requirements;
		if (!Array.isArray(list) || !list.every((r) => oneOf(VENDOR_REQUIREMENTS, r))) return { ok: false, field: "requirements" };
		// Kept in the catalogue's order, once each.
		set("requirements", VENDOR_REQUIREMENTS.filter((r) => (list as string[]).includes(r)));
	}
	if ("materialOnly" in raw && !set("materialOnly", typeof raw.materialOnly === "boolean" ? raw.materialOnly : undefined)) return { ok: false, field: "materialOnly" };
	if ("questionnaireMaxAgeMonths" in raw && !set("questionnaireMaxAgeMonths", int(raw.questionnaireMaxAgeMonths, VENDOR_LIMITS.questionnaireMinMonths, VENDOR_LIMITS.questionnaireMaxMonths)))
		return { ok: false, field: "questionnaireMaxAgeMonths" };
	if ("expiringWithinDays" in raw && !set("expiringWithinDays", int(raw.expiringWithinDays, VENDOR_LIMITS.expiringMinDays, VENDOR_LIMITS.expiringMaxDays))) return { ok: false, field: "expiringWithinDays" };
	if ("summary" in raw && !set("summary", text(raw.summary, VENDOR_LIMITS.standardSummary, scrub))) return { ok: false, field: "summary" };
	if ("documentName" in raw && !set("documentName", text(raw.documentName, VENDOR_LIMITS.docName, scrub))) return { ok: false, field: "documentName" };
	if ("documentLocation" in raw) {
		const location = text(raw.documentLocation, VENDOR_LIMITS.docLocation, scrub);
		if (location === undefined) return { ok: false, field: "documentLocation" };
		set("documentLocation", safeLocation(location));
	}
	if ("effectiveDate" in raw) {
		const value = day(raw.effectiveDate);
		if (value === undefined) return { ok: false, field: "effectiveDate" };
		if (JSON.stringify(value) !== JSON.stringify(base.effectiveDate)) changed.push("effectiveDate");
		out.effectiveDate = value;
	}
	return { ok: true, value: out, changed };
}

// ---------------------------------------------------------------- filters

export const DUE_DILIGENCE_STATUSES = ["current", "expiring", "missing", "not_applicable"] as const;
export type DueDiligenceStatus = (typeof DUE_DILIGENCE_STATUSES)[number];

export type VendorFilters = {
	status?: DueDiligenceStatus;
	category?: VendorCategory;
	/** An AI inventory key: vendors supplying or operating it. */
	asset?: string;
	/** Only vendors seen in AI traffic with nothing recorded yet. */
	unrecorded?: boolean;
	q?: string;
};

export function parseVendorFilters(params: URLSearchParams): VendorFilters {
	const out: VendorFilters = {};
	const status = params.get("status");
	if (oneOf(DUE_DILIGENCE_STATUSES, status)) out.status = status;
	const category = params.get("category");
	if (oneOf(VENDOR_CATEGORIES, category)) out.category = category;
	const asset = params.get("asset");
	if (isAssetKey(asset)) out.asset = asset;
	if (params.get("unrecorded") === "1") out.unrecorded = true;
	const q = (params.get("q") || "").trim().slice(0, VENDOR_LIMITS.search);
	if (q) out.q = q;
	return out;
}
