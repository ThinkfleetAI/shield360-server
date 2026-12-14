// SHIELD: NAIC AIS Program — reading what a route was sent. Pure: every
// parser takes the parsed JSON body and answers [error, value], the error
// being the message to send back with a 400.

import getMessage from "@/constants/messages";
import {
	AIS_LIMITS,
	APPROVER_BODIES,
	BOARD_REPORTING,
	COMMITTEE_KINDS,
	DOCUMENT_KINDS,
	MEMBER_ROLES,
	PERSON_KINDS,
	isDay,
	isRecordId,
	type ApproverBody,
	type BoardReporting,
	type CommitteeKind,
	type CommitteeMember,
	type DocumentKind,
	type DocumentSection,
	type FilingProfile,
	type PersonKind,
} from "./types";
import {
	EVIDENCE_KINDS,
	isEvidenceRecord,
	isEvidenceView,
	isExhibitBForm,
	itemDef,
	type DocumentRef,
	type EvidenceKind,
	type EvidenceRef,
	type ExhibitBForm,
} from "./exhibit-b";

type Parsed<T> = [string, null] | [null, T];
type Body = Record<string, unknown>;

const isObject = (value: unknown): value is Body => !!value && typeof value === "object" && !Array.isArray(value);
const has = (body: Body, key: string) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;

/** Text as stored: line endings normalised, control characters other than newline and tab dropped, trimmed. */
export function cleanText(value: string): string {
	// eslint-disable-next-line no-control-regex
	return value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
}

/** A text field: absent is allowed when not required; too long or not a string is an error naming it. */
function text(body: Body, key: string, max: number, label: string, required = false): Parsed<string | undefined> {
	const m = getMessage();
	if (!has(body, key)) return required ? [m.AIS_FIELD_REQUIRED(label), null] : [null, undefined];
	const raw = body[key];
	if (raw === null) return required ? [m.AIS_FIELD_REQUIRED(label), null] : [null, ""];
	if (typeof raw !== "string") return [m.AIS_FIELD_INVALID(label), null];
	const value = cleanText(raw);
	if (required && !value) return [m.AIS_FIELD_REQUIRED(label), null];
	if (value.length > max) return [m.AIS_FIELD_TOO_LONG(label, max), null];
	return [null, value];
}

function oneOf<T extends string>(body: Body, key: string, allowed: readonly T[], label: string, required = false): Parsed<T | undefined> {
	const m = getMessage();
	if (!has(body, key)) return required ? [m.AIS_FIELD_REQUIRED(label), null] : [null, undefined];
	const raw = body[key];
	if (typeof raw !== "string" || !(allowed as readonly string[]).includes(raw)) return [m.AIS_FIELD_INVALID(label), null];
	return [null, raw as T];
}

function day(body: Body, key: string, label: string, required = false): Parsed<string | null | undefined> {
	const m = getMessage();
	if (!has(body, key)) return required ? [m.AIS_FIELD_REQUIRED(label), null] : [null, undefined];
	const raw = body[key];
	if (raw === null || raw === "") return required ? [m.AIS_FIELD_REQUIRED(label), null] : [null, null];
	if (!isDay(raw)) return [m.AIS_FIELD_INVALID(label), null];
	return [null, raw];
}

function optionalId(body: Body, key: string, label: string): Parsed<string | null | undefined> {
	if (!has(body, key)) return [null, undefined];
	const raw = body[key];
	if (raw === null || raw === "") return [null, null];
	if (!isRecordId(raw)) return [getMessage().AIS_FIELD_INVALID(label), null];
	return [null, raw];
}

/** Runs the field parsers in order; the first error wins. */
function collect(steps: [string, Parsed<unknown>][]): Parsed<Body> {
	const out: Body = {};
	for (const [key, [err, value]] of steps) {
		if (err) return [err, null];
		if (value !== undefined) out[key] = value;
	}
	return [null, out];
}

// ------------------------------------------------------------ filing profile

export type FilingProfileInput = Omit<FilingProfile, "updatedAt">;

const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{2,}$/;

export function parseFilingProfile(input: unknown): Parsed<Partial<FilingProfileInput>> {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	const L = m.AIS_PROFILE_LABELS;
	const [err, out] = collect([
		["companyLegalName", text(input, "companyLegalName", AIS_LIMITS.short, L.companyLegalName)],
		["groupName", text(input, "groupName", AIS_LIMITS.short, L.groupName)],
		["naicCompanyCode", text(input, "naicCompanyCode", 20, L.naicCompanyCode)],
		["naicGroupCode", text(input, "naicGroupCode", 20, L.naicGroupCode)],
		["contactName", text(input, "contactName", AIS_LIMITS.short, L.contactName)],
		["contactTitle", text(input, "contactTitle", AIS_LIMITS.short, L.contactTitle)],
		["contactEmail", text(input, "contactEmail", 254, L.contactEmail)],
		["contactPhone", text(input, "contactPhone", 40, L.contactPhone)],
	]);
	if (err || !out) return [err || m.MALFORMED_INPUTS, null];
	// NAIC codes are digits; a company code (CoCode) is five, a group code up to four. Allow what a filer types, digits only.
	for (const key of ["naicCompanyCode", "naicGroupCode"] as const) {
		const v = out[key];
		if (typeof v === "string" && v && !/^\d{1,10}$/.test(v)) return [m.AIS_PROFILE_CODE_INVALID(L[key]), null];
	}
	if (typeof out.contactEmail === "string" && out.contactEmail && !EMAIL.test(out.contactEmail)) return [m.AIS_FIELD_INVALID(L.contactEmail), null];
	return [null, out as Partial<FilingProfileInput>];
}

// ----------------------------------------------------------------- documents

export type DocumentInput = {
	kind?: DocumentKind;
	title?: string;
	version?: string;
	governs?: string;
	reviewFrequencyMonths?: number;
	nextReviewOn?: string | null;
	location?: string;
	sections?: DocumentSection[];
};

export type DocumentCreate = DocumentInput & { kind: DocumentKind; title: string; version: string; seriesId: string | null };

function months(body: Body, key: string, label: string): Parsed<number | undefined> {
	if (!has(body, key)) return [null, undefined];
	const raw = body[key];
	if (typeof raw !== "number" || !Number.isInteger(raw) || raw < AIS_LIMITS.reviewMonthsMin || raw > AIS_LIMITS.reviewMonthsMax) {
		return [getMessage().AIS_FIELD_RANGE(label, AIS_LIMITS.reviewMonthsMin, AIS_LIMITS.reviewMonthsMax), null];
	}
	return [null, raw];
}

function sections(body: Body): Parsed<DocumentSection[] | undefined> {
	const m = getMessage();
	if (!has(body, "sections")) return [null, undefined];
	const raw = body.sections;
	if (!Array.isArray(raw) || raw.length > AIS_LIMITS.sections) return [m.AIS_SECTIONS_INVALID(AIS_LIMITS.sections), null];
	const out: DocumentSection[] = [];
	const ids = new Set<string>();
	for (const entry of raw) {
		if (!isObject(entry)) return [m.AIS_SECTIONS_INVALID(AIS_LIMITS.sections), null];
		const label = typeof entry.label === "string" ? cleanText(entry.label).slice(0, AIS_LIMITS.short) : "";
		const section = typeof entry.section === "string" ? cleanText(entry.section).slice(0, AIS_LIMITS.short) : "";
		const page = typeof entry.page === "string" ? cleanText(entry.page).slice(0, 40) : typeof entry.page === "number" ? String(entry.page) : "";
		if (!label && !section && !page) continue;
		let id = typeof entry.id === "string" && /^[a-z0-9-]{1,40}$/.test(entry.id) ? entry.id : `s${out.length + 1}`;
		while (ids.has(id)) id = `${id}-${out.length + 1}`;
		ids.add(id);
		out.push({ id, label, section, page });
	}
	return [null, out];
}

function documentFields(input: Body, required: boolean): Parsed<DocumentInput> {
	const L = getMessage().AIS_DOCUMENT_LABELS;
	return collect([
		["kind", oneOf(input, "kind", DOCUMENT_KINDS, L.kind, required)],
		["title", text(input, "title", AIS_LIMITS.title, L.title, required)],
		["version", text(input, "version", AIS_LIMITS.version, L.version, required)],
		["governs", text(input, "governs", AIS_LIMITS.text, L.governs)],
		["reviewFrequencyMonths", months(input, "reviewFrequencyMonths", L.reviewFrequencyMonths)],
		["nextReviewOn", day(input, "nextReviewOn", L.nextReviewOn)],
		["location", text(input, "location", AIS_LIMITS.location, L.location)],
		["sections", sections(input)],
	]) as Parsed<DocumentInput>;
}

export function parseDocumentCreate(input: unknown): Parsed<DocumentCreate> {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	const [err, fields] = documentFields(input, true);
	if (err || !fields) return [err || m.MALFORMED_INPUTS, null];
	const [idErr, seriesId] = optionalId(input, "seriesId", m.AIS_DOCUMENT_LABELS.series);
	if (idErr) return [idErr, null];
	return [null, { ...(fields as DocumentCreate), seriesId: seriesId ?? null }];
}

export type DocumentStep =
	| { action: "update"; fields: DocumentInput }
	| { action: "adopt"; adoptedOn: string; approvedByBody: ApproverBody; approvedByName: string; approvedByCommitteeId: string | null; note: string }
	| { action: "record_review"; reviewedOn: string; note: string }
	| { action: "retire"; note: string };

export function parseDocumentStep(input: unknown): Parsed<DocumentStep> {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	const L = m.AIS_DOCUMENT_LABELS;
	const action = input.action === undefined ? "update" : input.action;
	const [noteErr, note] = text(input, "note", AIS_LIMITS.text, L.note);
	if (noteErr) return [noteErr, null];
	switch (action) {
		case "update": {
			const [err, fields] = documentFields(input, false);
			if (err || !fields) return [err || m.MALFORMED_INPUTS, null];
			if (!Object.keys(fields).length) return [m.AIS_NOTHING_TO_CHANGE, null];
			return [null, { action: "update", fields }];
		}
		case "adopt": {
			const [err, out] = collect([
				["adoptedOn", day(input, "adoptedOn", L.adoptedOn, true)],
				["approvedByBody", oneOf(input, "approvedByBody", APPROVER_BODIES, L.approvedByBody, true)],
				["approvedByName", text(input, "approvedByName", AIS_LIMITS.short, L.approvedByName, true)],
				["approvedByCommitteeId", optionalId(input, "approvedByCommitteeId", L.approvedByCommitteeId)],
			]);
			if (err || !out) return [err || m.MALFORMED_INPUTS, null];
			return [
				null,
				{
					action: "adopt",
					adoptedOn: out.adoptedOn as string,
					approvedByBody: out.approvedByBody as ApproverBody,
					approvedByName: out.approvedByName as string,
					approvedByCommitteeId: (out.approvedByCommitteeId as string | null | undefined) ?? null,
					note: note ?? "",
				},
			];
		}
		case "record_review": {
			const [err, reviewedOn] = day(input, "reviewedOn", L.reviewedOn, true);
			if (err || !reviewedOn) return [err || m.MALFORMED_INPUTS, null];
			return [null, { action: "record_review", reviewedOn, note: note ?? "" }];
		}
		case "retire":
			return [null, { action: "retire", note: note ?? "" }];
		default:
			return [m.AIS_FIELD_INVALID(L.action), null];
	}
}

// ---------------------------------------------------------------- committees

export type CommitteeInput = {
	name?: string;
	kind?: CommitteeKind;
	charter?: string;
	charterDocumentId?: string | null;
	members?: CommitteeMember[];
	meetingCadence?: string;
	boardReporting?: BoardReporting;
	lastBoardReportOn?: string | null;
};

function members(body: Body): Parsed<CommitteeMember[] | undefined> {
	const m = getMessage();
	if (!has(body, "members")) return [null, undefined];
	const raw = body.members;
	if (!Array.isArray(raw) || raw.length > AIS_LIMITS.members) return [m.AIS_MEMBERS_INVALID(AIS_LIMITS.members), null];
	const out: CommitteeMember[] = [];
	for (const entry of raw) {
		if (!isObject(entry)) return [m.AIS_MEMBERS_INVALID(AIS_LIMITS.members), null];
		const name = typeof entry.name === "string" ? cleanText(entry.name).slice(0, AIS_LIMITS.short) : "";
		if (!name) continue;
		const title = typeof entry.title === "string" ? cleanText(entry.title).slice(0, AIS_LIMITS.short) : "";
		const role = (MEMBER_ROLES as readonly unknown[]).includes(entry.role) ? (entry.role as CommitteeMember["role"]) : "member";
		out.push({ name, title, role });
	}
	return [null, out];
}

export function parseCommittee(input: unknown, required: boolean): Parsed<CommitteeInput> {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	const L = m.AIS_COMMITTEE_LABELS;
	const [err, out] = collect([
		["name", text(input, "name", AIS_LIMITS.short, L.name, required)],
		["kind", oneOf(input, "kind", COMMITTEE_KINDS, L.kind)],
		["charter", text(input, "charter", AIS_LIMITS.text, L.charter)],
		["charterDocumentId", optionalId(input, "charterDocumentId", L.charterDocumentId)],
		["members", members(input)],
		["meetingCadence", text(input, "meetingCadence", AIS_LIMITS.short, L.meetingCadence)],
		["boardReporting", oneOf(input, "boardReporting", BOARD_REPORTING, L.boardReporting)],
		["lastBoardReportOn", day(input, "lastBoardReportOn", L.lastBoardReportOn)],
	]);
	if (err || !out) return [err || m.MALFORMED_INPUTS, null];
	if (!required && !Object.keys(out).length) return [m.AIS_NOTHING_TO_CHANGE, null];
	return [null, out as CommitteeInput];
}

export function parseReviewLink(input: unknown): Parsed<{ reviewId: string; linked: boolean }> {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	if (!isRecordId(input.reviewId)) return [m.AIS_FIELD_INVALID(m.AIS_COMMITTEE_LABELS.review), null];
	if (has(input, "linked") && typeof input.linked !== "boolean") return [m.AIS_FIELD_INVALID(m.AIS_COMMITTEE_LABELS.review), null];
	return [null, { reviewId: input.reviewId, linked: input.linked !== false }];
}

// -------------------------------------------------------------------- people

export type PersonInput = { kind?: PersonKind; name?: string; title?: string; area?: string; contact?: string; committeeId?: string | null };

export function parsePerson(input: unknown, required: boolean): Parsed<PersonInput> {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	const L = m.AIS_PERSON_LABELS;
	const [err, out] = collect([
		["kind", oneOf(input, "kind", PERSON_KINDS, L.kind, required)],
		["name", text(input, "name", AIS_LIMITS.short, L.name, required)],
		["title", text(input, "title", AIS_LIMITS.short, L.title)],
		["area", text(input, "area", AIS_LIMITS.short, L.area)],
		["contact", text(input, "contact", AIS_LIMITS.short, L.contact)],
		["committeeId", optionalId(input, "committeeId", L.committeeId)],
	]);
	if (err || !out) return [err || m.MALFORMED_INPUTS, null];
	if (!required && !Object.keys(out).length) return [m.AIS_NOTHING_TO_CHANGE, null];
	return [null, out as PersonInput];
}

// ------------------------------------------------------------------ training

export type ProgrammeInput = {
	title?: string;
	audience?: string;
	description?: string;
	documentId?: string | null;
	prohibitedPracticesRef?: string;
	frequencyMonths?: number | null;
};

export function parseProgramme(input: unknown, required: boolean): Parsed<ProgrammeInput> {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	const L = m.AIS_TRAINING_LABELS;
	let frequency: Parsed<number | null | undefined> = [null, undefined];
	if (has(input, "frequencyMonths")) frequency = input.frequencyMonths === null ? [null, null] : (months(input, "frequencyMonths", L.frequencyMonths) as Parsed<number | null | undefined>);
	const [err, out] = collect([
		["title", text(input, "title", AIS_LIMITS.title, L.title, required)],
		["audience", text(input, "audience", AIS_LIMITS.short, L.audience)],
		["description", text(input, "description", AIS_LIMITS.text, L.description)],
		["documentId", optionalId(input, "documentId", L.documentId)],
		["prohibitedPracticesRef", text(input, "prohibitedPracticesRef", AIS_LIMITS.short, L.prohibitedPracticesRef)],
		["frequencyMonths", frequency],
	]);
	if (err || !out) return [err || m.MALFORMED_INPUTS, null];
	if (!required && !Object.keys(out).length) return [m.AIS_NOTHING_TO_CHANGE, null];
	return [null, out as ProgrammeInput];
}

// ------------------------------------------------------------------ Exhibit B

export type AnswerInput = { form: ExhibitBForm; itemId: string; documentRefs: DocumentRef[]; evidenceRefs: EvidenceRef[]; text: string; draft: boolean };

export function parseAnswer(input: unknown): Parsed<AnswerInput> {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	if (!isExhibitBForm(input.form)) return [m.AIS_FIELD_INVALID(m.NAIC_FORM_LABEL), null];
	const def = itemDef(input.form, input.itemId);
	if (!def || def.heading) return [m.NAIC_ITEM_INVALID, null];
	const docs = input.documentRefs ?? [];
	if (!Array.isArray(docs) || docs.length > AIS_LIMITS.answerDocuments) return [m.NAIC_DOCUMENT_REFS_INVALID(AIS_LIMITS.answerDocuments), null];
	const documentRefs: DocumentRef[] = [];
	for (const d of docs) {
		if (!isObject(d) || !isRecordId(d.documentId)) return [m.NAIC_DOCUMENT_REFS_INVALID(AIS_LIMITS.answerDocuments), null];
		const section = typeof d.section === "string" ? cleanText(d.section).slice(0, AIS_LIMITS.short) : "";
		const page = typeof d.page === "string" ? cleanText(d.page).slice(0, 40) : typeof d.page === "number" ? String(d.page) : "";
		documentRefs.push({ documentId: d.documentId, section, page });
	}
	const evidence = input.evidenceRefs ?? [];
	if (!Array.isArray(evidence) || evidence.length > AIS_LIMITS.answerEvidence) return [m.NAIC_EVIDENCE_REFS_INVALID(AIS_LIMITS.answerEvidence), null];
	const evidenceRefs: EvidenceRef[] = [];
	const seen = new Set<string>();
	for (const e of evidence) {
		if (!isObject(e) || !EVIDENCE_KINDS.includes(e.kind as EvidenceKind)) return [m.NAIC_EVIDENCE_REFS_INVALID(AIS_LIMITS.answerEvidence), null];
		const kind = e.kind as EvidenceKind;
		let ref = "";
		if (isEvidenceRecord(kind)) {
			if (!isRecordId(e.ref)) return [m.NAIC_EVIDENCE_REFS_INVALID(AIS_LIMITS.answerEvidence), null];
			ref = e.ref;
		} else if (isEvidenceView(kind)) {
			// A view may name a part of it ("iso_42001" for controls); a short key only.
			ref = typeof e.ref === "string" && /^[a-z0-9_.-]{0,40}$/.test(e.ref) ? e.ref : "";
		}
		const label = typeof e.label === "string" ? cleanText(e.label).slice(0, AIS_LIMITS.short) : "";
		const key = `${kind}:${ref}`;
		if (seen.has(key)) continue;
		seen.add(key);
		evidenceRefs.push({ kind, ref, label });
	}
	const [textErr, answerText] = text(input, "text", AIS_LIMITS.answerText, m.NAIC_ANSWER_TEXT_LABEL);
	if (textErr) return [textErr, null];
	if (has(input, "draft") && typeof input.draft !== "boolean") return [m.AIS_FIELD_INVALID(m.NAIC_DRAFT_LABEL), null];
	return [null, { form: input.form, itemId: def.id, documentRefs, evidenceRefs, text: answerText ?? "", draft: input.draft === true && !!answerText }];
}
