// SHIELD: NAIC AIS Program — the read functions other packages use (the
// exhibit exporters among them), and Exhibit B as the page and the export
// see it. Everything takes the organisation id; nothing here reads a
// request.
//
//   readFilingProfile(organisationId)        the header every exhibit carries, or null
//   filingHeader(profile)                    the same as display lines
//   readAisProgram(organisationId)           documents (with approval history), committees, people, training
//   readExhibitBAnswers(organisationId, form) every item of the form with its answer and status

import getMessage from "@/constants/messages";
import { answerStatus, EMPTY_ANSWER, itemsOf, itemText, summarise, type AnswerStatus, type ExhibitBAnswer, type ExhibitBForm, type StatusSummary } from "./exhibit-b";
import type { ExhibitBExport } from "./export";
import { currentDocuments, loadProgramFacts, suggestionsFor, type Suggestion } from "./prefill";
import { getFilingProfile, listAnswers, listCommittees, listDocuments, listPeople, listTraining } from "./store";
import type { CommitteeView, DocumentView, FilingProfile, PersonView, TrainingView } from "./types";

export * from "./types";
export * from "./exhibit-b";
export { currentDocuments } from "./prefill";

/** The organisation's NAIC filing profile; null when nobody has saved one. */
export async function readFilingProfile(organisationId: string): Promise<FilingProfile | null> {
	return getFilingProfile(organisationId);
}

/** The profile as the header lines an exhibit prints: "Acme Mutual / Acme Group", "CoCode 12345 / Group 0123". */
export function filingHeader(profile: FilingProfile | null) {
	const m = getMessage();
	return {
		legalNames: [profile?.companyLegalName, profile?.groupName].filter(Boolean).join(" / "),
		codes: [profile?.naicCompanyCode ? m.NAIC_COMPANY_CODE(profile.naicCompanyCode) : "", profile?.naicGroupCode ? m.NAIC_GROUP_CODE(profile.naicGroupCode) : ""].filter(Boolean).join(" / "),
		contactName: profile?.contactName ?? "",
		contactTitle: profile?.contactTitle ?? "",
		contactEmail: profile?.contactEmail ?? "",
		contactPhone: profile?.contactPhone ?? "",
	};
}

export type AisProgram = {
	documents: DocumentView[];
	/** The version of each document that stands (adopted, else the newest draft). */
	current: DocumentView[];
	committees: CommitteeView[];
	accountableRoles: PersonView[];
	subjectMatterExperts: PersonView[];
	training: TrainingView[];
};

export async function readAisProgram(organisationId: string, now: Date = new Date()): Promise<AisProgram> {
	const [documents, committees, people, training] = await Promise.all([
		listDocuments(organisationId, now, { events: true }),
		listCommittees(organisationId),
		listPeople(organisationId),
		listTraining(organisationId),
	]);
	return {
		documents,
		current: currentDocuments(documents),
		committees,
		accountableRoles: people.filter((p) => p.kind === "accountable_role"),
		subjectMatterExperts: people.filter((p) => p.kind === "sme"),
		training,
	};
}

export type ExhibitBItemView = {
	id: string;
	parent: string | null;
	heading: boolean;
	question: string;
	answer: ExhibitBAnswer;
	status: AnswerStatus | null;
	suggestion: Suggestion | null;
};

export type ExhibitBView = { form: ExhibitBForm; items: ExhibitBItemView[]; summary: StatusSummary };

/** Every item of the form, in order, with its answer and status; with Shield360's suggestions when asked. */
export async function readExhibitBAnswers(organisationId: string, form: ExhibitBForm, options: { suggestions?: boolean; now?: Date } = {}): Promise<ExhibitBView> {
	const now = options.now ?? new Date();
	const [answers, facts] = await Promise.all([listAnswers(organisationId, form), options.suggestions ? loadProgramFacts(organisationId, now) : Promise.resolve(null)]);
	const suggestions = facts ? suggestionsFor(form, facts) : new Map<string, Suggestion>();
	const items: ExhibitBItemView[] = itemsOf(form).map((def) => {
		const answer = answers.get(def.id) ?? EMPTY_ANSWER;
		return {
			id: def.id,
			parent: def.parent,
			heading: def.heading,
			question: itemText(form, def.id),
			answer,
			status: def.heading ? null : answerStatus(answer),
			suggestion: def.heading ? null : suggestions.get(def.id) ?? null,
		};
	});
	return { form, items, summary: summarise(items.filter((i) => !i.heading).map((i) => i.status as AnswerStatus)) };
}

/** Exhibit B with everything its export needs: the answers, the referenced documents, the experts and the header. */
export async function exhibitBExport(organisationId: string, form: ExhibitBForm, now: Date = new Date()): Promise<ExhibitBExport> {
	const [view, profile, documents, people] = await Promise.all([
		readExhibitBAnswers(organisationId, form, { now }),
		readFilingProfile(organisationId),
		listDocuments(organisationId, now),
		listPeople(organisationId),
	]);
	const byId = new Map(documents.map((d) => [d.id, d]));
	const referenced = new Set<string>();
	const items = view.items.map((i) => {
		const documentRefs = i.answer.documentRefs
			.filter((r) => byId.has(r.documentId))
			.map((r) => {
				referenced.add(r.documentId);
				const d = byId.get(r.documentId)!;
				return { ...r, title: d.title, version: d.version };
			});
		return {
			id: i.id,
			ref: i.id,
			parent: i.parent,
			heading: i.heading,
			question: i.question,
			status: i.status,
			documentRefs,
			evidenceRefs: i.answer.evidenceRefs,
			text: i.answer.text,
			draft: i.answer.draft,
			updatedAt: i.answer.updatedAt,
		};
	});
	return {
		form,
		generatedAt: now.toISOString(),
		dateCompleted: now.toISOString().slice(0, 10),
		profile,
		items,
		summary: view.summary,
		documents: documents.filter((d) => referenced.has(d.id)),
		subjectMatterExperts: people.filter((p) => p.kind === "sme"),
	};
}
