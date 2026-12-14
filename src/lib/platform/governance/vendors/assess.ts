// SHIELD: third-party vendor oversight — the pure judgements. Which of the
// procurement standard's requirements a vendor meets, which are missing and
// which have expired or expire soon; the vendor list joined to the vendors the
// AI inventory saw; and the per-vendor summary the exporters read.
// Client-safe: no server imports.

import {
	AI_ONLY_REQUIREMENTS,
	AUDIT_AND_COOPERATION_TERMS,
	DUE_DILIGENCE_REQUIREMENTS,
	addDays,
	addMonths,
	dayOf,
	type AssuranceReport,
	type DueDiligenceStatus,
	type StandardInForce,
	type Vendor,
	type VendorCategory,
	type VendorFilters,
	type VendorRequirement,
} from "./types";

export const REQUIREMENT_STATES = ["met", "expiring", "expired", "missing", "not_applicable"] as const;
export type RequirementState = (typeof REQUIREMENT_STATES)[number];

export type RequirementResult = {
	requirement: VendorRequirement;
	state: RequirementState;
	/** When what meets it stops being current; null when it does not lapse, or nothing meets it. */
	expiresAt: string | null;
};

export type VendorAssessment = {
	/** current: every required check met; expiring: met, but something lapses soon; missing: something required is missing or expired. */
	status: DueDiligenceStatus;
	/** False for a vendor the standard does not cover (exempt, offboarded, or not material under a material-only standard). */
	applies: boolean;
	results: RequirementResult[];
	/** Requirements missing or expired. */
	failing: VendorRequirement[];
	expiring: VendorRequirement[];
	/** The earliest day something required lapses, past or upcoming. */
	nextExpiry: string | null;
};

/** The vendor facts the judgement reads. A vendor seen in AI traffic with no record is all nulls. */
export type VendorFacts = Pick<
	Vendor,
	| "category"
	| "material"
	| "status"
	| "assetKeys"
	| "contractStart"
	| "contractEnd"
	| "autoRenews"
	| "auditRights"
	| "regulatoryCooperation"
	| "dataUseRestrictions"
	| "modelChangeNotice"
	| "subcontractorsDisclosed"
	| "questionnaireDate"
	| "questionnaireResult"
	| "assuranceReports"
	| "modelDocsReceivedAt"
	| "validationEvidenceAt"
	| "insuranceExpiresAt"
	| "riskRating"
	| "riskReason"
	| "nextReviewAt"
>;

/** What an AI vendor seen in traffic, with nothing recorded about it, is judged on. */
export const UNRECORDED_FACTS: VendorFacts = {
	category: "ai_provider",
	material: false,
	status: "active",
	assetKeys: [],
	contractStart: null,
	contractEnd: null,
	autoRenews: false,
	auditRights: null,
	regulatoryCooperation: null,
	dataUseRestrictions: null,
	modelChangeNotice: null,
	subcontractorsDisclosed: null,
	questionnaireDate: null,
	questionnaireResult: null,
	assuranceReports: [],
	modelDocsReceivedAt: null,
	validationEvidenceAt: null,
	insuranceExpiresAt: null,
	riskRating: null,
	riskReason: "",
	nextReviewAt: null,
};

/** A vendor that provides AI, or supplies or operates an AI system. */
export const isAiVendor = (v: Pick<VendorFacts, "category" | "assetKeys">) => v.category === "ai_provider" || v.assetKeys.length > 0;

/** When an assurance report stops being current: its own expiry, else twelve months after its period ends. */
export const reportExpiry = (r: AssuranceReport): string | null => r.expiresAt ?? (r.periodEnd ? addMonths(r.periodEnd, 12) : null);

/** The latest-lapsing report, or null when none says when it lapses. */
function latestReportExpiry(reports: AssuranceReport[]): string | null {
	let latest: string | null = null;
	for (const r of reports) {
		const e = reportExpiry(r);
		if (e && (!latest || e > latest)) latest = e;
	}
	return latest;
}

/**
 * One requirement's state. A dated item is met until its day, expiring within
 * `expiringWithinDays` of it and expired after it (the day itself still counts).
 */
export function requirementState(requirement: VendorRequirement, v: VendorFacts, standard: StandardInForce, today: string): RequirementResult {
	const byExpiry = (expiresAt: string | null): RequirementResult => {
		if (!expiresAt) return { requirement, state: "missing", expiresAt: null };
		if (expiresAt < today) return { requirement, state: "expired", expiresAt };
		if (expiresAt <= addDays(today, standard.expiringWithinDays)) return { requirement, state: "expiring", expiresAt };
		return { requirement, state: "met", expiresAt };
	};
	const flag = (value: boolean | null): RequirementResult => ({ requirement, state: value === true ? "met" : "missing", expiresAt: null });
	if (AI_ONLY_REQUIREMENTS.includes(requirement) && !isAiVendor(v)) return { requirement, state: "not_applicable", expiresAt: null };
	switch (requirement) {
		case "questionnaire":
			if (!v.questionnaireDate || v.questionnaireResult === "unsatisfactory" || !v.questionnaireResult) return { requirement, state: "missing", expiresAt: null };
			return byExpiry(addMonths(v.questionnaireDate, standard.questionnaireMaxAgeMonths));
		case "assurance_report":
			return byExpiry(latestReportExpiry(v.assuranceReports));
		case "model_documentation":
			return { requirement, state: v.modelDocsReceivedAt ? "met" : "missing", expiresAt: null };
		case "validation_evidence":
			return { requirement, state: v.validationEvidenceAt ? "met" : "missing", expiresAt: null };
		case "insurance":
			return byExpiry(v.insuranceExpiresAt);
		case "risk_rated":
			return { requirement, state: v.riskRating && v.riskReason.trim() ? "met" : "missing", expiresAt: null };
		case "review_current":
			return byExpiry(v.nextReviewAt);
		case "contract_current":
			if (!v.contractStart && !v.contractEnd) return { requirement, state: "missing", expiresAt: null };
			if (!v.contractEnd || v.autoRenews) return { requirement, state: "met", expiresAt: null };
			return byExpiry(v.contractEnd);
		case "audit_rights":
			return flag(v.auditRights);
		case "regulatory_cooperation":
			return flag(v.regulatoryCooperation);
		case "data_use_restrictions":
			return flag(v.dataUseRestrictions);
		case "model_change_notice":
			return flag(v.modelChangeNotice);
		case "subcontractors":
			return flag(v.subcontractorsDisclosed);
	}
}

/** Whether the standard covers the vendor at all. */
export const standardApplies = (v: Pick<VendorFacts, "status" | "material">, standard: StandardInForce) => v.status === "active" && (!standard.materialOnly || v.material);

/** A vendor against the standard: each required check, and the vendor's due diligence status. */
export function assessVendor(v: VendorFacts, standard: StandardInForce, now: Date): VendorAssessment {
	const today = dayOf(now);
	const applies = standardApplies(v, standard);
	const results = standard.requirements.map((r) => requirementState(r, v, standard, today));
	if (!applies) return { status: "not_applicable", applies, results, failing: [], expiring: [], nextExpiry: null };
	const failing = results.filter((r) => r.state === "missing" || r.state === "expired").map((r) => r.requirement);
	const expiring = results.filter((r) => r.state === "expiring").map((r) => r.requirement);
	const expiries = results.map((r) => r.expiresAt).filter((d): d is string => !!d).sort();
	return { status: failing.length ? "missing" : expiring.length ? "expiring" : "current", applies, results, failing, expiring, nextExpiry: expiries[0] ?? null };
}

// ---------------------------------------------------------------- the list

/** A vendor the AI inventory found: its key, its name as a person reads it, and what the inventory records. */
export type InventoryVendor = { key: string; name: string; owner: string; status: string; active: boolean; lastSeen: string | null };

/** One row of the vendor list: a record, or a vendor seen in AI traffic that nothing is recorded about yet. */
export type VendorRow = {
	vendorKey: string;
	name: string;
	category: VendorCategory;
	/** Null until someone records the vendor. */
	vendor: Vendor | null;
	/** What the AI inventory knows, when it saw the vendor. */
	inventory: InventoryVendor | null;
	assessment: VendorAssessment;
	/** The next review's day has passed. */
	reviewOverdue: boolean;
};

export type VendorSummary = {
	total: number;
	current: number;
	expiring: number;
	missing: number;
	notApplicable: number;
	/** Vendors seen in AI traffic with nothing recorded. */
	unrecorded: number;
	reviewOverdue: number;
};

/** Facts of a record, for the judgement. */
export const factsOf = (v: Vendor): VendorFacts => v;

/**
 * The vendor list: every record, and every vendor the inventory saw that has
 * no record (judged on nothing, so its due diligence is missing). Retired
 * inventory vendors without a record are left out.
 */
export function buildVendorRows(records: Vendor[], inventory: InventoryVendor[] | null, standard: StandardInForce, now: Date): VendorRow[] {
	const today = dayOf(now);
	const seen = new Map((inventory ?? []).map((i) => [i.key, i]));
	const rows: VendorRow[] = records.map((v) => ({
		vendorKey: v.vendorKey,
		name: v.name,
		category: v.category,
		vendor: v,
		inventory: seen.get(v.vendorKey) ?? null,
		assessment: assessVendor(factsOf(v), standard, now),
		reviewOverdue: v.status === "active" && !!v.nextReviewAt && v.nextReviewAt < today,
	}));
	const recorded = new Set(records.map((v) => v.vendorKey));
	for (const i of inventory ?? []) {
		if (recorded.has(i.key) || i.status === "retired") continue;
		rows.push({ vendorKey: i.key, name: i.name, category: "ai_provider", vendor: null, inventory: i, assessment: assessVendor(UNRECORDED_FACTS, standard, now), reviewOverdue: false });
	}
	return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export function summariseVendorRows(rows: VendorRow[]): VendorSummary {
	const count = (status: DueDiligenceStatus) => rows.filter((r) => r.assessment.status === status).length;
	return {
		total: rows.length,
		current: count("current"),
		expiring: count("expiring"),
		missing: count("missing"),
		notApplicable: count("not_applicable"),
		unrecorded: rows.filter((r) => !r.vendor).length,
		reviewOverdue: rows.filter((r) => r.reviewOverdue).length,
	};
}

export function filterVendorRows(rows: VendorRow[], filters: VendorFilters): VendorRow[] {
	const q = filters.q?.toLowerCase();
	return rows.filter((r) => {
		if (filters.status && r.assessment.status !== filters.status) return false;
		if (filters.category && r.category !== filters.category) return false;
		if (filters.unrecorded && r.vendor) return false;
		if (filters.asset && !(r.vendor?.assetKeys.includes(filters.asset) || r.vendorKey === filters.asset)) return false;
		if (q && !`${r.name} ${r.vendorKey} ${r.vendor?.services ?? ""}`.toLowerCase().includes(q)) return false;
		return true;
	});
}

// ---------------------------------------------------------------- controls

/** One vendor as the controls read it: no free text beyond the vendor's name. */
export type VendorCheckRow = {
	key: string;
	name: string;
	recorded: boolean;
	applies: boolean;
	status: DueDiligenceStatus;
	/** Due diligence the standard requires that is missing or expired. */
	dueDiligenceFailing: VendorRequirement[];
	dueDiligenceExpiring: VendorRequirement[];
	/** Of audit rights and the duty to cooperate with regulators, those the contract is not recorded to have. */
	termsMissing: VendorRequirement[];
};

export type VendorEvidence = { standardVersion: number | null; rows: VendorCheckRow[] };

export function vendorEvidence(rows: VendorRow[], standard: StandardInForce): VendorEvidence {
	const dd = new Set<VendorRequirement>(DUE_DILIGENCE_REQUIREMENTS);
	return {
		standardVersion: standard.version,
		rows: rows.map((r) => {
			const facts = r.vendor ? factsOf(r.vendor) : UNRECORDED_FACTS;
			return {
				key: r.vendorKey,
				name: r.name,
				recorded: !!r.vendor,
				applies: r.assessment.applies,
				status: r.assessment.status,
				dueDiligenceFailing: r.assessment.failing.filter((x) => dd.has(x)),
				dueDiligenceExpiring: r.assessment.expiring.filter((x) => dd.has(x)),
				termsMissing: AUDIT_AND_COOPERATION_TERMS.filter((t) => (t === "audit_rights" ? facts.auditRights : facts.regulatoryCooperation) !== true),
			};
		}),
	};
}

// ---------------------------------------------------------------- exporters

/**
 * One vendor's oversight as an exporter reads it (the NAIC Supplement's
 * Exhibit B 3m–3n and narrative items on vendors and third-party professional
 * providers, Exhibit C items 5–6, Exhibit D's third-party sources). Choices,
 * dates and references; the free text a person typed is limited to the
 * services, the risk reason and document names.
 */
export type VendorOversightSummary = {
	vendorKey: string;
	name: string;
	recorded: boolean;
	category: VendorCategory;
	professionalService: Vendor["professionalService"];
	material: boolean;
	status: Vendor["status"];
	services: string;
	systems: Vendor["systems"];
	contract: {
		start: string | null;
		end: string | null;
		renewalDate: string | null;
		autoRenews: boolean;
		auditRights: boolean | null;
		regulatoryCooperation: boolean | null;
		dataUseRestrictions: boolean | null;
		modelChangeNotice: boolean | null;
		subcontractorsDisclosed: boolean | null;
	};
	dueDiligence: {
		status: DueDiligenceStatus;
		/** The standard version it was judged against; null for the default baseline. */
		standardVersion: number | null;
		requirements: RequirementResult[];
		questionnaire: { date: string | null; result: Vendor["questionnaireResult"] };
		assuranceReports: Vendor["assuranceReports"];
		modelDocumentationReceivedAt: string | null;
		validationEvidenceReceivedAt: string | null;
		insurance: { coverage: string; expiresAt: string | null };
	};
	risk: { rating: Vendor["riskRating"]; reason: string };
	review: { cadenceMonths: number | null; lastReviewedAt: string | null; nextReviewAt: string | null; overdue: boolean };
	findingIds: string[];
	documents: Vendor["documents"];
};

export function oversightSummary(row: VendorRow, standard: StandardInForce): VendorOversightSummary {
	const v = row.vendor;
	return {
		vendorKey: row.vendorKey,
		name: row.name,
		recorded: !!v,
		category: row.category,
		professionalService: v?.professionalService ?? "",
		material: v?.material ?? false,
		status: v?.status ?? "active",
		services: v?.services ?? "",
		systems: v?.systems ?? [],
		contract: {
			start: v?.contractStart ?? null,
			end: v?.contractEnd ?? null,
			renewalDate: v?.renewalDate ?? null,
			autoRenews: v?.autoRenews ?? false,
			auditRights: v?.auditRights ?? null,
			regulatoryCooperation: v?.regulatoryCooperation ?? null,
			dataUseRestrictions: v?.dataUseRestrictions ?? null,
			modelChangeNotice: v?.modelChangeNotice ?? null,
			subcontractorsDisclosed: v?.subcontractorsDisclosed ?? null,
		},
		dueDiligence: {
			status: row.assessment.status,
			standardVersion: standard.version,
			requirements: row.assessment.results,
			questionnaire: { date: v?.questionnaireDate ?? null, result: v?.questionnaireResult ?? null },
			assuranceReports: v?.assuranceReports ?? [],
			modelDocumentationReceivedAt: v?.modelDocsReceivedAt ?? null,
			validationEvidenceReceivedAt: v?.validationEvidenceAt ?? null,
			insurance: { coverage: v?.insuranceCoverage ?? "", expiresAt: v?.insuranceExpiresAt ?? null },
		},
		risk: { rating: v?.riskRating ?? null, reason: v?.riskReason ?? "" },
		review: { cadenceMonths: v?.reviewCadenceMonths ?? null, lastReviewedAt: v?.lastReviewedAt ?? null, nextReviewAt: v?.nextReviewAt ?? null, overdue: row.reviewOverdue },
		findingIds: v?.findingIds ?? [],
		documents: v?.documents ?? [],
	};
}

/** The vendors behind one AI inventory asset: those that supply or operate it, or the vendor itself for a vendor key. */
export const summariesForAsset = (summaries: VendorOversightSummary[], assetKey: string): VendorOversightSummary[] =>
	summaries.filter((s) => s.vendorKey === assetKey || s.systems.some((x) => x.assetKey === assetKey));
