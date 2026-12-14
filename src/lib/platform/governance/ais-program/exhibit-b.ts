// SHIELD: NAIC AIS Program — Exhibit B of the AI Risk Evaluation Supplement
// v6.0, as a structure: the Checklist's items 1, 2, 2a–2c and 3a–3p and the
// Narrative's questions, in the Supplement's order. The wording itself is in
// the message catalog (NAIC_EXHIBIT_B_CHECKLIST_TEXT, NAIC_EXHIBIT_B_NARRATIVE_TEXT),
// word for word. Pure: the page, the routes and the exporters all read it.
//
// A heading (checklist 3, narrative "Discuss the uses of AI Systems that:")
// groups the items under it and takes no answer. An item is answered by a
// program document and its section or page, by links to what Shield360
// records, and by free text — any of them.

import getMessage from "@/constants/messages";
import { AIS_LIMITS, AIS_PAGE_HREF, type DocumentKind } from "./types";

export const EXHIBIT_B_FORMS = ["checklist", "narrative"] as const;
export type ExhibitBForm = (typeof EXHIBIT_B_FORMS)[number];
export const isExhibitBForm = (value: unknown): value is ExhibitBForm => (EXHIBIT_B_FORMS as readonly unknown[]).includes(value);

export type ExhibitBItemDef = {
	id: string;
	/** The item it sits under, for indentation. */
	parent: string | null;
	heading: boolean;
	/** The program documents whose kind usually answers it: offered first, and suggested when one exists. */
	documentKinds: DocumentKind[];
	/** The Shield360 records that usually evidence it (EVIDENCE_VIEWS keys). */
	evidence: EvidenceView[];
};

const item = (id: string, parent: string | null, documentKinds: DocumentKind[] = [], evidence: EvidenceView[] = [], heading = false): ExhibitBItemDef => ({
	id,
	parent,
	heading,
	documentKinds,
	evidence,
});

export const CHECKLIST_ITEMS: readonly ExhibitBItemDef[] = Object.freeze([
	item("1", null, ["program"]),
	item("2", null, ["program"], ["management_reviews"]),
	item("2a", "2", ["program"], ["management_reviews"]),
	item("2b", "2", ["program", "training"], ["training"]),
	item("2c", "2", ["model_risk", "program"], ["risk_register", "impact_assessments"]),
	item("3", null, [], [], true),
	item("3a", "3", ["program"], ["risk_register"]),
	item("3b", "3", ["program"]),
	item("3c", "3", ["model_risk"], ["risk_register", "impact_assessments", "intake"]),
	item("3d", "3", ["model_risk", "program"], ["impact_assessments"]),
	item("3e", "3", ["model_risk"], ["risk_register"]),
	item("3f", "3", ["model_risk"]),
	item("3g", "3", ["program", "ai_use_policy"], ["controls"]),
	item("3h", "3", ["model_risk"], ["impact_assessments"]),
	item("3i", "3", ["data_governance"], ["policies", "coverage"]),
	item("3j", "3"),
	item("3k", "3", ["consumer_disclosure"]),
	item("3l", "3", ["training", "ai_use_policy", "acceptable_use"], ["training"]),
	item("3m", "3", ["vendor_procurement"], ["intake"]),
	item("3n", "3", ["vendor_procurement", "model_risk"], ["inventory", "intake"]),
	item("3o", "3", ["program", "model_risk"], ["change_control", "transports"]),
	item("3p", "3", ["model_risk"], ["internal_audits", "management_reviews", "impact_assessments"]),
]);

export const NARRATIVE_ITEMS: readonly ExhibitBItemDef[] = Object.freeze([
	item("N1", null, ["program"]),
	item("N2", null, ["program"]),
	item("N3", null, ["program"], ["management_reviews"]),
	item("N4", null, ["program"], ["findings", "internal_audits"]),
	item("N5", null, ["program"], ["management_reviews", "internal_audits", "controls"]),
	item("N6", null, ["program"]),
	item("N7", null, ["program"], ["risk_register"]),
	item("N8", null, ["model_risk"], ["impact_assessments"]),
	item("N9", null, ["model_risk", "program"], ["risk_register", "impact_assessments"]),
	item("N10", null, [], [], true),
	item("N10a", "N10", ["model_risk"], ["inventory"]),
	item("N10b", "N10", ["model_risk"], ["inventory", "impact_assessments"]),
	item("N10c", "N10", ["model_risk"], ["inventory"]),
	item("N10d", "N10", ["model_risk"], ["inventory"]),
	item("N11", null, ["model_risk", "program"], ["change_control", "transports"]),
	item("N12", null, [], [], true),
	item("N12a", "N12", ["model_risk"], ["risk_register", "impact_assessments", "intake"]),
	item("N12b", "N12", ["program", "model_risk"], ["change_control", "transports"]),
	item("N13", null, ["vendor_procurement", "model_risk"], ["intake"]),
	item("N13a", "N13", ["model_risk"]),
	item("N13b", "N13", ["vendor_procurement", "model_risk"], ["inventory"]),
	item("N13c", "N13", ["model_risk"]),
	item("N13d", "N13", ["model_risk"]),
	item("N14", null, ["vendor_procurement"], ["intake"]),
	item("N14a", "N14", ["vendor_procurement"]),
	item("N15", null, ["program"], ["controls"]),
	item("N16", null, ["program"], ["management_reviews"]),
	item("N17", null, ["model_risk", "program"], ["change_control", "impact_assessments"]),
	item("N18", null, [], [], true),
	item("N18a", "N18", ["ai_use_policy", "acceptable_use"], ["coverage", "inventory"]),
	item("N18b", "N18", ["data_governance", "acceptable_use"], ["policies"]),
	item("N18c", "N18", ["ai_use_policy", "acceptable_use"], ["policies", "intake"]),
	item("N18d", "N18", ["ai_use_policy", "model_risk"], ["intake", "impact_assessments"]),
]);

export const itemsOf = (form: ExhibitBForm) => (form === "checklist" ? CHECKLIST_ITEMS : NARRATIVE_ITEMS);

export function itemDef(form: ExhibitBForm, id: unknown): ExhibitBItemDef | null {
	if (typeof id !== "string") return null;
	return itemsOf(form).find((i) => i.id === id) ?? null;
}

/** The item's wording, word for word from the Supplement. */
export function itemText(form: ExhibitBForm, id: string): string {
	const m = getMessage();
	const texts: Record<string, string> = form === "checklist" ? m.NAIC_EXHIBIT_B_CHECKLIST_TEXT : m.NAIC_EXHIBIT_B_NARRATIVE_TEXT;
	return texts[id] ?? "";
}

/** How an item is numbered in the export: the checklist's own refs, the narrative's in order. */
export const itemRef = (form: ExhibitBForm, id: string) => (form === "checklist" ? id : id.replace(/^N/, ""));

// ------------------------------------------------------------------ evidence

/** Pages of Shield360 an answer can point at as evidence. */
export const EVIDENCE_VIEWS = [
	"controls",
	"inventory",
	"risk_register",
	"impact_assessments",
	"intake",
	"findings",
	"internal_audits",
	"management_reviews",
	"change_control",
	"transports",
	"audit_log",
	"policies",
	"coverage",
	"evidence_package",
	"training",
	"governance",
] as const;
export type EvidenceView = (typeof EVIDENCE_VIEWS)[number];

/** One record of Shield360 an answer can point at. */
export const EVIDENCE_RECORDS = ["internal_audit", "management_review", "finding", "intake_request", "impact_assessment", "committee", "training_programme", "document"] as const;
export type EvidenceRecord = (typeof EVIDENCE_RECORDS)[number];

export type EvidenceKind = EvidenceView | EvidenceRecord;
export const EVIDENCE_KINDS: readonly EvidenceKind[] = [...EVIDENCE_VIEWS, ...EVIDENCE_RECORDS];

export const VIEW_HREFS: Record<EvidenceView, string> = {
	controls: "/compliance/controls",
	inventory: "/compliance/ai-inventory",
	risk_register: "/compliance/risk-register",
	impact_assessments: "/compliance/impact-assessments",
	intake: "/compliance/ai-requests",
	findings: "/compliance/findings",
	internal_audits: "/compliance/internal-audits",
	management_reviews: "/compliance/management-review",
	change_control: "/compliance/change-control",
	transports: "/compliance/transports",
	audit_log: "/compliance/audit-log",
	policies: "/compliance/policies",
	coverage: "/visibility/coverage",
	evidence_package: "/compliance/controls",
	training: `${AIS_PAGE_HREF}?tab=training`,
	governance: `${AIS_PAGE_HREF}?tab=governance`,
};

/** A link to one record; records in an environment open in the environment selected. */
export function evidenceHref(kind: EvidenceKind, ref: string): string {
	const id = encodeURIComponent(ref);
	switch (kind) {
		case "internal_audit":
			return `/compliance/internal-audits?audit=${id}`;
		case "management_review":
			return `/compliance/management-review?review=${id}`;
		case "finding":
			return `/compliance/findings?finding=${id}`;
		case "intake_request":
			return `/compliance/ai-requests?request=${id}`;
		case "impact_assessment":
			return `/compliance/impact-assessments?assessment=${id}`;
		case "committee":
			return `${AIS_PAGE_HREF}?tab=governance`;
		case "training_programme":
			return `${AIS_PAGE_HREF}?tab=training`;
		case "document":
			return `${AIS_PAGE_HREF}?tab=program`;
		default:
			return VIEW_HREFS[kind as EvidenceView] ?? AIS_PAGE_HREF;
	}
}

export const isEvidenceView = (kind: unknown): kind is EvidenceView => (EVIDENCE_VIEWS as readonly unknown[]).includes(kind);
export const isEvidenceRecord = (kind: unknown): kind is EvidenceRecord => (EVIDENCE_RECORDS as readonly unknown[]).includes(kind);

// ------------------------------------------------------------------- answers

export type DocumentRef = { documentId: string; section: string; page: string };
export type EvidenceRef = { kind: EvidenceKind; ref: string; label: string };

export type ExhibitBAnswer = {
	documentRefs: DocumentRef[];
	evidenceRefs: EvidenceRef[];
	text: string;
	/** The text is Shield360's draft and nobody has confirmed it. */
	draft: boolean;
	updatedAt: string | null;
	updatedByUserId: string | null;
};

export const EMPTY_ANSWER: ExhibitBAnswer = { documentRefs: [], evidenceRefs: [], text: "", draft: false, updatedAt: null, updatedByUserId: null };

export const ANSWER_STATUSES = ["answered", "partial", "missing"] as const;
export type AnswerStatus = (typeof ANSWER_STATUSES)[number];

/**
 * answered: confirmed free text, or a document pinned to a section or page;
 * partial: something is there but not enough on its own — evidence links
 * only, a document without a section or page, or an unconfirmed draft;
 * missing: nothing.
 */
export function answerStatus(answer: Pick<ExhibitBAnswer, "documentRefs" | "evidenceRefs" | "text" | "draft"> | null | undefined): AnswerStatus {
	if (!answer) return "missing";
	const text = answer.text.trim();
	const pinned = answer.documentRefs.some((d) => d.section.trim() || d.page.trim());
	if ((text && !answer.draft) || pinned) return "answered";
	if (text || answer.documentRefs.length || answer.evidenceRefs.length) return "partial";
	return "missing";
}

export type StatusSummary = Record<AnswerStatus, number> & { total: number };

export function summarise(statuses: AnswerStatus[]): StatusSummary {
	const out: StatusSummary = { answered: 0, partial: 0, missing: 0, total: statuses.length };
	for (const s of statuses) out[s] += 1;
	return out;
}

const clean = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim().slice(0, max) : "");

/** The answer as stored JSON reads back; anything malformed is dropped. */
export function storedDocumentRefs(raw: unknown): DocumentRef[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
		.map((r) => ({ documentId: clean(r.documentId, 40), section: clean(r.section, AIS_LIMITS.short), page: clean(r.page, 40) }))
		.filter((r) => r.documentId)
		.slice(0, AIS_LIMITS.answerDocuments);
}

export function storedEvidenceRefs(raw: unknown): EvidenceRef[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
		.map((r) => ({ kind: r.kind as EvidenceKind, ref: clean(r.ref, 64), label: clean(r.label, AIS_LIMITS.short) }))
		.filter((r) => EVIDENCE_KINDS.includes(r.kind))
		.slice(0, AIS_LIMITS.answerEvidence);
}
