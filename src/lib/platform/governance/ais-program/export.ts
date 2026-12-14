// SHIELD: NAIC AIS Program — Exhibit B as a file to submit. Pure.
//
// The completed Checklist or Narrative in the Supplement's own order and
// words, under the header the Supplement asks for (company and group names,
// NAIC codes, contact, date completed) from the organisation's filing
// profile; then the documents the answers reference (the Supplement asks for
// them to be included in the submission) and the subject-matter experts.
//
// Drawn three ways: the evidence package's report model (one HTML page and a
// PDF, by the same renderers), CSV (one row per item) and JSON (everything,
// untruncated). A draft Shield360 wrote and nobody confirmed is labelled so in
// every format.

import getMessage from "@/constants/messages";
import { controlsCsvField } from "@/lib/platform/governance/controls/csv";
import type { ReportCell, ReportModel, ReportSection } from "@/lib/platform/governance/evidence-package/report-model";
import { itemRef, type AnswerStatus, type DocumentRef, type EvidenceRef, type ExhibitBForm, type StatusSummary } from "./exhibit-b";
import type { DocumentView, FilingProfile, PersonView } from "./types";

export type ExhibitBExportItem = {
	id: string;
	ref: string;
	parent: string | null;
	heading: boolean;
	question: string;
	status: AnswerStatus | null;
	documentRefs: (DocumentRef & { title: string; version: string })[];
	evidenceRefs: EvidenceRef[];
	text: string;
	draft: boolean;
	updatedAt: string | null;
};

export type ExhibitBExport = {
	form: ExhibitBForm;
	generatedAt: string;
	dateCompleted: string;
	profile: FilingProfile | null;
	items: ExhibitBExportItem[];
	summary: StatusSummary;
	documents: DocumentView[];
	subjectMatterExperts: PersonView[];
};

const TONE: Record<AnswerStatus, "good" | "warn" | "bad"> = { answered: "good", partial: "warn", missing: "bad" };

/** "AI Use Policy v2.1 — §4, p. 7" */
export function documentRefText(ref: { title: string; version: string; section: string; page: string }): string {
	const m = getMessage();
	const where = [ref.section, ref.page ? m.NAIC_PAGE(ref.page) : ""].filter(Boolean).join(", ");
	return `${ref.title}${ref.version ? ` ${m.NAIC_VERSION(ref.version)}` : ""}${where ? ` — ${where}` : ""}`;
}

/** The header lines the Supplement's form asks for, in its own labels. */
export function headerDetails(form: ExhibitBForm, profile: FilingProfile | null, dateCompleted: string): { label: string; value: string }[] {
	const m = getMessage();
	const p = profile;
	const names = [p?.companyLegalName, p?.groupName].filter(Boolean).join(" / ");
	const codes = [p?.naicCompanyCode ? m.NAIC_COMPANY_CODE(p.naicCompanyCode) : "", p?.naicGroupCode ? m.NAIC_GROUP_CODE(p.naicGroupCode) : ""].filter(Boolean).join(" / ");
	const contact = [p?.contactName, p?.contactTitle].filter(Boolean).join(", ");
	const labels = form === "checklist" ? m.NAIC_HEADER_LABELS_CHECKLIST : m.NAIC_HEADER_LABELS_NARRATIVE;
	const none = m.NAIC_HEADER_NOT_SET;
	return [
		{ label: labels.names, value: names || none },
		{ label: labels.codes, value: codes || none },
		{ label: labels.contact, value: contact || none },
		{ label: labels.email, value: p?.contactEmail || none },
		...(p?.contactPhone ? [{ label: m.AIS_PROFILE_LABELS.contactPhone, value: p.contactPhone }] : []),
		{ label: labels.date, value: dateCompleted },
	];
}

function answerCell(item: ExhibitBExportItem): string {
	const m = getMessage();
	const parts = [
		item.text ? `${item.draft ? `${m.NAIC_DRAFT_MARK} ` : ""}${item.text}` : "",
		item.evidenceRefs.length ? m.NAIC_EXPORT_EVIDENCE(item.evidenceRefs.map((e) => e.label || e.kind).join("; ")) : "",
	].filter(Boolean);
	return parts.join("\n\n");
}

export function exhibitBReport(data: ExhibitBExport): ReportModel {
	const m = getMessage();
	const section = (s: Partial<ReportSection> & Pick<ReportSection, "id" | "title">): ReportSection => ({ summary: null, table: null, list: null, footnote: null, ...s });
	const indent = (item: ExhibitBExportItem) => (item.parent ? "    " : "");
	const rows: ReportCell[][] = data.items.map((item) => {
		const ref = itemRef(data.form, item.id);
		if (item.heading) return data.form === "checklist" ? [ref, item.question, "", "", ""] : [ref, item.question, "", ""];
		const status: ReportCell = item.status ? { text: m.NAIC_STATUS_LABELS[item.status], tone: TONE[item.status] } : "";
		const docs = item.documentRefs.map(documentRefText).join("\n");
		return data.form === "checklist"
			? [ref, `${indent(item)}${item.question}`, docs, answerCell(item), status]
			: [ref, `${indent(item)}${item.question}`, [docs, answerCell(item)].filter(Boolean).join("\n\n"), status];
	});
	const s = data.summary;
	const sections: ReportSection[] = [
		section({
			id: "exhibit-b",
			title: data.form === "checklist" ? m.NAIC_EXHIBIT_B_CHECKLIST_TITLE : m.NAIC_EXHIBIT_B_NARRATIVE_TITLE,
			summary: m.NAIC_EXPORT_SUMMARY(s.answered, s.partial, s.missing),
			table: {
				headers: data.form === "checklist" ? m.NAIC_CHECKLIST_HEADERS : m.NAIC_NARRATIVE_HEADERS,
				widths: data.form === "checklist" ? [0.6, 3, 2, 3.4, 1] : [0.6, 3.2, 5.2, 1],
				rows,
				truncated: null,
			},
			footnote: m.NAIC_EXPORT_FULL_TEXT,
		}),
		section({
			id: "documents",
			title: m.NAIC_EXPORT_DOCUMENTS_TITLE,
			summary: m.NAIC_EXPORT_DOCUMENTS_SUMMARY,
			table: {
				headers: m.NAIC_DOCUMENT_HEADERS,
				widths: [2.4, 1.4, 0.8, 1, 1.6, 2.4],
				rows: data.documents.map((d) => [
					d.title,
					m.AIS_DOCUMENT_KIND_LABELS[d.kind] ?? d.kind,
					d.version,
					d.adoptedOn ?? m.AIS_DOCUMENT_STATUS_LABELS[d.status],
					d.approvedByName ? `${d.approvedByName}${d.approvedByBody ? ` (${m.AIS_APPROVER_LABELS[d.approvedByBody]})` : ""}` : "",
					d.location,
				]),
				truncated: null,
			},
		}),
		section({
			id: "experts",
			title: m.NAIC_EXPORT_SMES_TITLE,
			summary: m.NAIC_EXPORT_SMES_SUMMARY,
			table: { headers: m.NAIC_SME_HEADERS, widths: [1.6, 1.6, 2, 2], rows: data.subjectMatterExperts.map((p) => [p.name, p.title, p.area, p.contact]), truncated: null },
		}),
	];
	return {
		title: data.form === "checklist" ? m.NAIC_EXHIBIT_B_CHECKLIST_TITLE : m.NAIC_EXHIBIT_B_NARRATIVE_TITLE,
		subtitle: m.NAIC_EXPORT_SUBTITLE,
		kicker: m.NAIC_EXPORT_KICKER,
		footer: m.NAIC_EXPORT_FOOTER(data.form === "checklist" ? m.NAIC_FORM_LABELS.checklist : m.NAIC_FORM_LABELS.narrative),
		notice: { title: m.NAIC_EXPORT_NOTICE_TITLE, text: m.NAIC_EXPORT_NOTICE },
		details: headerDetails(data.form, data.profile, data.dateCompleted),
		packageId: "",
		signature: { signed: false, keyId: null, text: "" },
		sections,
	};
}

/** One row per item, headings included; every answer in full. */
export function exhibitBCsv(data: ExhibitBExport): string {
	const header = ["form", "ref", "item_id", "question", "status", "documents", "evidence", "response", "draft", "updated_at"];
	const lines = [header.join(",")];
	for (const item of data.items) {
		lines.push(
			[
				data.form,
				itemRef(data.form, item.id),
				item.id,
				item.question,
				item.status ?? "",
				item.documentRefs.map(documentRefText).join("; "),
				item.evidenceRefs.map((e) => e.label || e.kind).join("; "),
				item.text,
				item.heading ? "" : item.draft ? "true" : "false",
				item.updatedAt ?? "",
			]
				.map(controlsCsvField)
				.join(",")
		);
	}
	return `${lines.join("\r\n")}\r\n`;
}

export function exhibitBJson(data: ExhibitBExport): string {
	return JSON.stringify({ supplement: getMessage().NAIC_SUPPLEMENT_NAME, exhibit: "B", ...data }, null, 2);
}
