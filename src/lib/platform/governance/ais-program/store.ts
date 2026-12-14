// SHIELD: NAIC AIS Program — the records, read and written for one
// organisation. Every query names the organisation, so an id from another
// organisation reads as "not found". References between records (a
// committee, a document, a management review) are checked to belong to the
// same organisation before they are stored.

import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { AnswerInput, CommitteeInput, DocumentCreate, DocumentStep, FilingProfileInput, PersonInput, ProgrammeInput } from "./input";
import type { CompletionRow } from "./training-import";
import { isEvidenceRecord, storedDocumentRefs, storedEvidenceRefs, type ExhibitBAnswer, type ExhibitBForm } from "./exhibit-b";
import {
	AIS_LIMITS,
	addMonths,
	dayKey,
	dayOf,
	nextBoardReport,
	reviewState,
	type BoardReporting,
	type CommitteeKind,
	type CommitteeMember,
	type CommitteeView,
	type DocumentEventAction,
	type DocumentSection,
	type DocumentView,
	type FilingProfile,
	type PersonView,
	type TrainingView,
} from "./types";

export type Refusal = { status: number; err: string };
type Result<T> = [Refusal, null] | [null, T];

const refuse = (status: number, err: string): [Refusal, null] => [{ status, err }, null];

// ------------------------------------------------------------ filing profile

type ProfileRow = Prisma.NaicFilingProfileGetPayload<object>;

const profileView = (row: ProfileRow): FilingProfile => ({
	companyLegalName: row.companyLegalName,
	groupName: row.groupName,
	naicCompanyCode: row.naicCompanyCode,
	naicGroupCode: row.naicGroupCode,
	contactName: row.contactName,
	contactTitle: row.contactTitle,
	contactEmail: row.contactEmail,
	contactPhone: row.contactPhone,
	updatedAt: row.updatedAt.toISOString(),
});

export async function getFilingProfile(organisationId: string): Promise<FilingProfile | null> {
	const row = await prisma.naicFilingProfile.findUnique({ where: { organisationId } });
	return row ? profileView(row) : null;
}

export async function saveFilingProfile(organisationId: string, input: Partial<FilingProfileInput>, userId: string | null): Promise<FilingProfile> {
	const row = await prisma.naicFilingProfile.upsert({
		where: { organisationId },
		create: { organisationId, ...input, updatedByUserId: userId },
		update: { ...input, updatedByUserId: userId },
	});
	return profileView(row);
}

// ----------------------------------------------------------------- documents

type DocumentRow = Prisma.AisProgramDocumentGetPayload<object>;
type EventRow = Prisma.AisProgramDocumentEventGetPayload<object>;

function storedSections(raw: unknown): DocumentSection[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
		.map((s) => ({ id: String(s.id ?? ""), label: String(s.label ?? ""), section: String(s.section ?? ""), page: String(s.page ?? "") }))
		.filter((s) => s.id);
}

export function documentView(row: DocumentRow, now: Date, events?: EventRow[]): DocumentView {
	return {
		id: row.id,
		seriesId: row.seriesId,
		kind: row.kind as DocumentView["kind"],
		title: row.title,
		version: row.version,
		status: row.status as DocumentView["status"],
		adoptedOn: dayKey(row.adoptedOn),
		approvedByBody: row.approvedByBody as DocumentView["approvedByBody"],
		approvedByName: row.approvedByName,
		approvedByCommitteeId: row.approvedByCommitteeId,
		governs: row.governs,
		reviewFrequencyMonths: row.reviewFrequencyMonths,
		nextReviewOn: dayKey(row.nextReviewOn),
		lastReviewedOn: dayKey(row.lastReviewedOn),
		location: row.location,
		sections: storedSections(row.sections),
		review: reviewState(row.status, row.nextReviewOn, now),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		...(events
			? {
					events: events.map((e) => ({
						id: e.id,
						action: e.action as DocumentEventAction,
						approvedByBody: e.approvedByBody,
						approvedByName: e.approvedByName,
						note: e.note,
						actorUserId: e.actorUserId,
						createdAt: e.createdAt.toISOString(),
					})),
				}
			: {}),
	};
}

/** Every version of every document, newest first within a kind; with their steps when asked. */
export async function listDocuments(organisationId: string, now: Date, options: { events?: boolean } = {}): Promise<DocumentView[]> {
	const rows = await prisma.aisProgramDocument.findMany({
		where: { organisationId },
		orderBy: [{ kind: "asc" }, { createdAt: "desc" }],
		take: AIS_LIMITS.documentsPerOrg,
		...(options.events ? { include: { events: { orderBy: { createdAt: "asc" }, take: 200 } } } : {}),
	});
	return rows.map((row) => documentView(row, now, options.events ? (row as DocumentRow & { events: EventRow[] }).events : undefined));
}

export async function getDocument(organisationId: string, id: string, now: Date): Promise<DocumentView | null> {
	const row = await prisma.aisProgramDocument.findFirst({ where: { id, organisationId }, include: { events: { orderBy: { createdAt: "asc" }, take: 200 } } });
	return row ? documentView(row, now, row.events) : null;
}

async function committeeInOrg(organisationId: string, id: string | null | undefined) {
	if (!id) return true;
	return !!(await prisma.aisCommittee.findFirst({ where: { id, organisationId }, select: { id: true } }));
}

async function documentInOrg(organisationId: string, id: string | null | undefined) {
	if (!id) return true;
	return !!(await prisma.aisProgramDocument.findFirst({ where: { id, organisationId }, select: { id: true } }));
}

const sectionsJson = (sections: DocumentSection[] | undefined) => (sections === undefined ? undefined : (sections as unknown as Prisma.InputJsonValue));

export async function createDocument(organisationId: string, input: DocumentCreate, userId: string | null, now: Date): Promise<Result<DocumentView>> {
	const m = getMessage();
	if ((await prisma.aisProgramDocument.count({ where: { organisationId } })) >= AIS_LIMITS.documentsPerOrg) return refuse(409, m.AIS_TOO_MANY(AIS_LIMITS.documentsPerOrg));
	let seriesId: string | null = null;
	if (input.seriesId) {
		const series = await prisma.aisProgramDocument.findFirst({ where: { organisationId, seriesId: input.seriesId }, select: { seriesId: true, kind: true } });
		if (!series) return refuse(404, m.AIS_DOCUMENT_NOT_FOUND);
		if (series.kind !== input.kind) return refuse(400, m.AIS_DOCUMENT_SERIES_KIND);
		if (await prisma.aisProgramDocument.findFirst({ where: { organisationId, seriesId: input.seriesId, status: "draft" }, select: { id: true } })) {
			return refuse(409, m.AIS_DOCUMENT_DRAFT_EXISTS);
		}
		seriesId = series.seriesId;
	}
	// The id is made here so a first version can be its own series in one insert.
	const id = randomUUID().replace(/-/g, "");
	const row = await prisma.$transaction(async (tx) => {
		const created = await tx.aisProgramDocument.create({
			data: {
				id,
				organisationId,
				seriesId: seriesId ?? id,
				kind: input.kind,
				title: input.title,
				version: input.version,
				governs: input.governs ?? "",
				reviewFrequencyMonths: input.reviewFrequencyMonths ?? 12,
				nextReviewOn: input.nextReviewOn ? dayOf(input.nextReviewOn) : null,
				location: input.location ?? "",
				sections: sectionsJson(input.sections) ?? [],
				createdByUserId: userId,
				updatedByUserId: userId,
			},
		});
		await tx.aisProgramDocumentEvent.create({ data: { documentId: id, organisationId, action: "created", actorUserId: userId } });
		return created;
	});
	return [null, documentView(row, now)];
}

export async function stepDocument(organisationId: string, id: string, step: DocumentStep, userId: string | null, now: Date): Promise<Result<{ document: DocumentView; changed: string[]; superseded: string[] }>> {
	const m = getMessage();
	const row = await prisma.aisProgramDocument.findFirst({ where: { id, organisationId } });
	if (!row) return refuse(404, m.AIS_DOCUMENT_NOT_FOUND);
	if (row.status === "retired" || row.status === "superseded") return refuse(409, m.AIS_DOCUMENT_CLOSED);
	const superseded: string[] = [];
	let changed: string[] = [];
	const event = async (tx: Prisma.TransactionClient, action: DocumentEventAction, extra: { approvedByBody?: string; approvedByName?: string; note?: string } = {}) =>
		tx.aisProgramDocumentEvent.create({ data: { documentId: id, organisationId, action, actorUserId: userId, ...extra } });

	if (step.action === "update") {
		const f = step.fields;
		// The wording and identity of an adopted version are what was approved; a change is a new version.
		if (row.status !== "draft" && (f.kind !== undefined || f.title !== undefined || f.version !== undefined || f.governs !== undefined)) {
			return refuse(409, m.AIS_DOCUMENT_ADOPTED_LOCKED);
		}
		const data: Prisma.AisProgramDocumentUpdateInput = { updatedByUserId: userId };
		if (f.kind !== undefined && f.kind !== row.kind) {
			if ((await prisma.aisProgramDocument.count({ where: { organisationId, seriesId: row.seriesId } })) > 1) return refuse(400, m.AIS_DOCUMENT_SERIES_KIND);
			data.kind = f.kind;
		}
		if (f.title !== undefined) data.title = f.title;
		if (f.version !== undefined) data.version = f.version;
		if (f.governs !== undefined) data.governs = f.governs;
		if (f.reviewFrequencyMonths !== undefined) data.reviewFrequencyMonths = f.reviewFrequencyMonths;
		if (f.nextReviewOn !== undefined) data.nextReviewOn = f.nextReviewOn ? dayOf(f.nextReviewOn) : null;
		if (f.location !== undefined) data.location = f.location;
		if (f.sections !== undefined) data.sections = sectionsJson(f.sections);
		changed = Object.keys(f).filter((k) => (f as Record<string, unknown>)[k] !== undefined);
		const updated = await prisma.$transaction(async (tx) => {
			const u = await tx.aisProgramDocument.update({ where: { id }, data });
			await event(tx, "updated", { note: changed.join(",").slice(0, 200) });
			return u;
		});
		return [null, { document: documentView(updated, now), changed, superseded }];
	}

	if (step.action === "adopt") {
		if (row.status !== "draft") return refuse(409, m.AIS_DOCUMENT_NOT_DRAFT);
		if (step.approvedByBody === "committee" && !step.approvedByCommitteeId) return refuse(400, m.AIS_DOCUMENT_COMMITTEE_REQUIRED);
		if (!(await committeeInOrg(organisationId, step.approvedByCommitteeId))) return refuse(404, m.AIS_COMMITTEE_NOT_FOUND);
		const adoptedOn = dayOf(step.adoptedOn);
		if (adoptedOn.getTime() > now.getTime()) return refuse(400, m.AIS_DOCUMENT_ADOPTED_FUTURE);
		const nextReviewOn = row.nextReviewOn && row.nextReviewOn.getTime() > adoptedOn.getTime() ? row.nextReviewOn : addMonths(adoptedOn, row.reviewFrequencyMonths);
		const updated = await prisma.$transaction(async (tx) => {
			const previous = await tx.aisProgramDocument.findMany({ where: { organisationId, seriesId: row.seriesId, status: "adopted", id: { not: id } }, select: { id: true } });
			for (const p of previous) {
				await tx.aisProgramDocument.update({ where: { id: p.id }, data: { status: "superseded", updatedByUserId: userId } });
				await tx.aisProgramDocumentEvent.create({ data: { documentId: p.id, organisationId, action: "superseded", actorUserId: userId, note: id } });
				superseded.push(p.id);
			}
			const u = await tx.aisProgramDocument.update({
				where: { id },
				data: {
					status: "adopted",
					adoptedOn,
					approvedByBody: step.approvedByBody,
					approvedByName: step.approvedByName,
					approvedByCommitteeId: step.approvedByCommitteeId,
					nextReviewOn,
					reviewAlertedFor: null,
					updatedByUserId: userId,
				},
			});
			await event(tx, "adopted", { approvedByBody: step.approvedByBody, approvedByName: step.approvedByName, note: step.note });
			return u;
		});
		return [null, { document: documentView(updated, now), changed: ["status"], superseded }];
	}

	if (step.action === "record_review") {
		if (row.status !== "adopted") return refuse(409, m.AIS_DOCUMENT_NOT_ADOPTED);
		const reviewedOn = dayOf(step.reviewedOn);
		if (reviewedOn.getTime() > now.getTime()) return refuse(400, m.AIS_DOCUMENT_REVIEWED_FUTURE);
		const updated = await prisma.$transaction(async (tx) => {
			const u = await tx.aisProgramDocument.update({
				where: { id },
				data: { lastReviewedOn: reviewedOn, nextReviewOn: addMonths(reviewedOn, row.reviewFrequencyMonths), reviewAlertedFor: null, updatedByUserId: userId },
			});
			await event(tx, "reviewed", { note: step.note });
			return u;
		});
		return [null, { document: documentView(updated, now), changed: ["lastReviewedOn", "nextReviewOn"], superseded }];
	}

	const updated = await prisma.$transaction(async (tx) => {
		const u = await tx.aisProgramDocument.update({ where: { id }, data: { status: "retired", updatedByUserId: userId } });
		await event(tx, "retired", { note: step.note });
		return u;
	});
	return [null, { document: documentView(updated, now), changed: ["status"], superseded }];
}

/** Only a draft can be deleted; an adopted version stays as the record of what was approved. */
export async function deleteDocument(organisationId: string, id: string): Promise<Refusal | null> {
	const m = getMessage();
	const row = await prisma.aisProgramDocument.findFirst({ where: { id, organisationId }, select: { status: true } });
	if (!row) return { status: 404, err: m.AIS_DOCUMENT_NOT_FOUND };
	if (row.status !== "draft") return { status: 409, err: m.AIS_DOCUMENT_DELETE_DRAFT_ONLY };
	await prisma.aisProgramDocument.deleteMany({ where: { id, organisationId, status: "draft" } });
	return null;
}

// ---------------------------------------------------------------- committees

type CommitteeRow = Prisma.AisCommitteeGetPayload<{ include: { managementReviews: { select: { id: true; title: true; meetingDate: true; status: true; databaseConfigId: true } } } }>;

function storedMembers(raw: unknown): CommitteeMember[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
		.map((x) => ({ name: String(x.name ?? ""), title: String(x.title ?? ""), role: (x.role as CommitteeMember["role"]) || "member" }))
		.filter((x) => x.name);
}

const REVIEW_SELECT = { id: true, title: true, meetingDate: true, status: true, databaseConfigId: true } as const;

function committeeView(row: CommitteeRow): CommitteeView {
	const reporting = row.boardReporting as BoardReporting;
	return {
		id: row.id,
		name: row.name,
		kind: row.kind as CommitteeKind,
		charter: row.charter,
		charterDocumentId: row.charterDocumentId,
		members: storedMembers(row.members),
		meetingCadence: row.meetingCadence,
		boardReporting: reporting,
		lastBoardReportOn: dayKey(row.lastBoardReportOn),
		nextBoardReportDue: dayKey(nextBoardReport(reporting, row.lastBoardReportOn)),
		reviews: row.managementReviews
			.map((r) => ({ id: r.id, title: r.title, meetingDate: dayKey(r.meetingDate) ?? "", status: r.status, databaseConfigId: r.databaseConfigId }))
			.sort((a, b) => b.meetingDate.localeCompare(a.meetingDate)),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function listCommittees(organisationId: string): Promise<CommitteeView[]> {
	const rows = await prisma.aisCommittee.findMany({
		where: { organisationId },
		include: { managementReviews: { select: REVIEW_SELECT, orderBy: { meetingDate: "desc" }, take: 50 } },
		orderBy: { createdAt: "asc" },
		take: AIS_LIMITS.committeesPerOrg,
	});
	return rows.map(committeeView);
}

const committeeData = (input: CommitteeInput) => ({
	...(input.name !== undefined ? { name: input.name } : {}),
	...(input.kind !== undefined ? { kind: input.kind } : {}),
	...(input.charter !== undefined ? { charter: input.charter } : {}),
	...(input.charterDocumentId !== undefined ? { charterDocumentId: input.charterDocumentId } : {}),
	...(input.members !== undefined ? { members: input.members as unknown as Prisma.InputJsonValue } : {}),
	...(input.meetingCadence !== undefined ? { meetingCadence: input.meetingCadence } : {}),
	...(input.boardReporting !== undefined ? { boardReporting: input.boardReporting } : {}),
	...(input.lastBoardReportOn !== undefined ? { lastBoardReportOn: input.lastBoardReportOn ? dayOf(input.lastBoardReportOn) : null } : {}),
});

export async function createCommittee(organisationId: string, input: CommitteeInput, userId: string | null): Promise<Result<CommitteeView>> {
	const m = getMessage();
	if ((await prisma.aisCommittee.count({ where: { organisationId } })) >= AIS_LIMITS.committeesPerOrg) return refuse(409, m.AIS_TOO_MANY(AIS_LIMITS.committeesPerOrg));
	if (!(await documentInOrg(organisationId, input.charterDocumentId))) return refuse(404, m.AIS_DOCUMENT_NOT_FOUND);
	const row = await prisma.aisCommittee.create({
		data: { organisationId, name: input.name ?? "", ...committeeData(input), createdByUserId: userId, updatedByUserId: userId },
		include: { managementReviews: { select: REVIEW_SELECT } },
	});
	return [null, committeeView(row)];
}

export async function updateCommittee(organisationId: string, id: string, input: CommitteeInput, userId: string | null): Promise<Result<CommitteeView>> {
	const m = getMessage();
	if (!(await committeeInOrg(organisationId, id))) return refuse(404, m.AIS_COMMITTEE_NOT_FOUND);
	if (!(await documentInOrg(organisationId, input.charterDocumentId))) return refuse(404, m.AIS_DOCUMENT_NOT_FOUND);
	const row = await prisma.aisCommittee.update({
		where: { id },
		data: { ...committeeData(input), updatedByUserId: userId },
		include: { managementReviews: { select: REVIEW_SELECT, orderBy: { meetingDate: "desc" }, take: 50 } },
	});
	return [null, committeeView(row)];
}

export async function deleteCommittee(organisationId: string, id: string): Promise<Refusal | null> {
	const m = getMessage();
	if (!(await committeeInOrg(organisationId, id))) return { status: 404, err: m.AIS_COMMITTEE_NOT_FOUND };
	await prisma.$transaction([
		prisma.aisProgramPerson.updateMany({ where: { organisationId, committeeId: id }, data: { committeeId: null } }),
		prisma.aisProgramDocument.updateMany({ where: { organisationId, approvedByCommitteeId: id }, data: { approvedByCommitteeId: null } }),
		prisma.aisCommittee.deleteMany({ where: { id, organisationId } }),
	]);
	return null;
}

/** Links (or unlinks) a management review held in one of the organisation's environments. */
export async function linkReview(organisationId: string, committeeId: string, reviewId: string, linked: boolean): Promise<Result<CommitteeView>> {
	const m = getMessage();
	if (!(await committeeInOrg(organisationId, committeeId))) return refuse(404, m.AIS_COMMITTEE_NOT_FOUND);
	const review = await prisma.managementReview.findFirst({
		where: { id: reviewId, databaseConfig: { project: { organisationId } } },
		select: { id: true, aisCommitteeId: true },
	});
	if (!review) return refuse(404, m.AIS_REVIEW_NOT_FOUND);
	if (!linked && review.aisCommitteeId !== committeeId) return refuse(409, m.AIS_REVIEW_NOT_LINKED);
	await prisma.managementReview.update({ where: { id: reviewId }, data: { aisCommitteeId: linked ? committeeId : null } });
	const row = await prisma.aisCommittee.findFirst({
		where: { id: committeeId, organisationId },
		include: { managementReviews: { select: REVIEW_SELECT, orderBy: { meetingDate: "desc" }, take: 50 } },
	});
	return row ? [null, committeeView(row)] : refuse(404, m.AIS_COMMITTEE_NOT_FOUND);
}

/** The organisation's management reviews, newest first, for linking to a committee. */
export async function organisationReviews(organisationId: string) {
	const rows = await prisma.managementReview.findMany({
		where: { databaseConfig: { project: { organisationId } } },
		select: { ...REVIEW_SELECT, aisCommitteeId: true, databaseConfig: { select: { environment: true, project: { select: { name: true } } } } },
		orderBy: { meetingDate: "desc" },
		take: 200,
	});
	return rows.map((r) => ({
		id: r.id,
		title: r.title,
		meetingDate: dayKey(r.meetingDate) ?? "",
		status: r.status,
		committeeId: r.aisCommitteeId,
		environment: [r.databaseConfig?.project?.name, r.databaseConfig?.environment].filter(Boolean).join(" / "),
	}));
}

// -------------------------------------------------------------------- people

type PersonRow = Prisma.AisProgramPersonGetPayload<object>;

const personView = (row: PersonRow): PersonView => ({
	id: row.id,
	kind: row.kind as PersonView["kind"],
	name: row.name,
	title: row.title,
	area: row.area,
	contact: row.contact,
	committeeId: row.committeeId,
	updatedAt: row.updatedAt.toISOString(),
});

export async function listPeople(organisationId: string): Promise<PersonView[]> {
	const rows = await prisma.aisProgramPerson.findMany({ where: { organisationId }, orderBy: [{ kind: "asc" }, { name: "asc" }], take: AIS_LIMITS.peoplePerOrg });
	return rows.map(personView);
}

const personData = (input: PersonInput) => Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));

export async function createPerson(organisationId: string, input: PersonInput, userId: string | null): Promise<Result<PersonView>> {
	const m = getMessage();
	if ((await prisma.aisProgramPerson.count({ where: { organisationId } })) >= AIS_LIMITS.peoplePerOrg) return refuse(409, m.AIS_TOO_MANY(AIS_LIMITS.peoplePerOrg));
	if (!(await committeeInOrg(organisationId, input.committeeId))) return refuse(404, m.AIS_COMMITTEE_NOT_FOUND);
	const row = await prisma.aisProgramPerson.create({
		data: { organisationId, kind: input.kind ?? "sme", name: input.name ?? "", ...personData(input), createdByUserId: userId, updatedByUserId: userId },
	});
	return [null, personView(row)];
}

export async function updatePerson(organisationId: string, id: string, input: PersonInput, userId: string | null): Promise<Result<PersonView>> {
	const m = getMessage();
	if (!(await prisma.aisProgramPerson.findFirst({ where: { id, organisationId }, select: { id: true } }))) return refuse(404, m.AIS_PERSON_NOT_FOUND);
	if (!(await committeeInOrg(organisationId, input.committeeId))) return refuse(404, m.AIS_COMMITTEE_NOT_FOUND);
	const row = await prisma.aisProgramPerson.update({ where: { id }, data: { ...personData(input), updatedByUserId: userId } });
	return [null, personView(row)];
}

export async function deletePerson(organisationId: string, id: string): Promise<Refusal | null> {
	const { count } = await prisma.aisProgramPerson.deleteMany({ where: { id, organisationId } });
	return count ? null : { status: 404, err: getMessage().AIS_PERSON_NOT_FOUND };
}

// ------------------------------------------------------------------ training

type ProgrammeRow = Prisma.AisTrainingProgrammeGetPayload<object>;

async function trainingStats(organisationId: string, ids: string[]) {
	if (!ids.length) return { stats: new Map(), people: new Map(), batches: new Map() };
	const [stats, people, batches] = await Promise.all([
		prisma.aisTrainingCompletion.groupBy({ by: ["programmeId"], where: { organisationId, programmeId: { in: ids } }, _count: { _all: true }, _min: { completedOn: true }, _max: { completedOn: true } }),
		prisma.aisTrainingCompletion.groupBy({ by: ["programmeId", "personKey"], where: { organisationId, programmeId: { in: ids } } }),
		prisma.aisTrainingCompletion.groupBy({ by: ["programmeId", "importBatchId"], where: { organisationId, programmeId: { in: ids } }, _count: { _all: true }, _min: { createdAt: true } }),
	]);
	const peopleBy = new Map<string, number>();
	for (const p of people) peopleBy.set(p.programmeId, (peopleBy.get(p.programmeId) ?? 0) + 1);
	const batchesBy = new Map<string, TrainingView["batches"]>();
	for (const b of batches) {
		const list = batchesBy.get(b.programmeId) ?? [];
		list.push({ id: b.importBatchId, rows: b._count._all, importedAt: (b._min.createdAt ?? new Date(0)).toISOString() });
		batchesBy.set(b.programmeId, list);
	}
	return { stats: new Map(stats.map((s) => [s.programmeId, s])), people: peopleBy, batches: batchesBy };
}

function programmeView(row: ProgrammeRow, s: Awaited<ReturnType<typeof trainingStats>>): TrainingView {
	const stat = s.stats.get(row.id);
	return {
		id: row.id,
		title: row.title,
		audience: row.audience,
		description: row.description,
		documentId: row.documentId,
		prohibitedPracticesRef: row.prohibitedPracticesRef,
		frequencyMonths: row.frequencyMonths,
		completions: stat?._count._all ?? 0,
		people: s.people.get(row.id) ?? 0,
		firstCompletedOn: dayKey(stat?._min.completedOn ?? null),
		lastCompletedOn: dayKey(stat?._max.completedOn ?? null),
		batches: (s.batches.get(row.id) ?? []).sort((a: { importedAt: string }, b: { importedAt: string }) => b.importedAt.localeCompare(a.importedAt)).slice(0, 20),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function listTraining(organisationId: string): Promise<TrainingView[]> {
	const rows = await prisma.aisTrainingProgramme.findMany({ where: { organisationId }, orderBy: { createdAt: "asc" }, take: AIS_LIMITS.programmesPerOrg });
	const s = await trainingStats(organisationId, rows.map((r) => r.id));
	return rows.map((r) => programmeView(r, s));
}

async function oneProgramme(organisationId: string, id: string): Promise<TrainingView | null> {
	const row = await prisma.aisTrainingProgramme.findFirst({ where: { id, organisationId } });
	if (!row) return null;
	return programmeView(row, await trainingStats(organisationId, [row.id]));
}

const programmeData = (input: ProgrammeInput) => Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));

export async function createProgramme(organisationId: string, input: ProgrammeInput, userId: string | null): Promise<Result<TrainingView>> {
	const m = getMessage();
	if ((await prisma.aisTrainingProgramme.count({ where: { organisationId } })) >= AIS_LIMITS.programmesPerOrg) return refuse(409, m.AIS_TOO_MANY(AIS_LIMITS.programmesPerOrg));
	if (!(await documentInOrg(organisationId, input.documentId))) return refuse(404, m.AIS_DOCUMENT_NOT_FOUND);
	const row = await prisma.aisTrainingProgramme.create({ data: { organisationId, title: input.title ?? "", ...programmeData(input), createdByUserId: userId, updatedByUserId: userId } });
	return [null, programmeView(row, await trainingStats(organisationId, []))];
}

export async function updateProgramme(organisationId: string, id: string, input: ProgrammeInput, userId: string | null): Promise<Result<TrainingView>> {
	const m = getMessage();
	if (!(await prisma.aisTrainingProgramme.findFirst({ where: { id, organisationId }, select: { id: true } }))) return refuse(404, m.AIS_TRAINING_NOT_FOUND);
	if (!(await documentInOrg(organisationId, input.documentId))) return refuse(404, m.AIS_DOCUMENT_NOT_FOUND);
	await prisma.aisTrainingProgramme.update({ where: { id }, data: { ...programmeData(input), updatedByUserId: userId } });
	const view = await oneProgramme(organisationId, id);
	return view ? [null, view] : refuse(404, m.AIS_TRAINING_NOT_FOUND);
}

export async function deleteProgramme(organisationId: string, id: string): Promise<Refusal | null> {
	const { count } = await prisma.aisTrainingProgramme.deleteMany({ where: { id, organisationId } });
	return count ? null : { status: 404, err: getMessage().AIS_TRAINING_NOT_FOUND };
}

/** Stores the rows as one import batch; a completion already recorded (same person, same day) is skipped. */
export async function importCompletions(
	organisationId: string,
	programmeId: string,
	rows: CompletionRow[],
	userId: string | null
): Promise<Result<{ batchId: string; imported: number; alreadyRecorded: number; programme: TrainingView }>> {
	const m = getMessage();
	if (!(await prisma.aisTrainingProgramme.findFirst({ where: { id: programmeId, organisationId }, select: { id: true } }))) return refuse(404, m.AIS_TRAINING_NOT_FOUND);
	const batchId = randomUUID();
	const { count } = rows.length
		? await prisma.aisTrainingCompletion.createMany({
				data: rows.map((r) => ({
					programmeId,
					organisationId,
					person: r.person,
					email: r.email,
					personKey: r.personKey,
					completedOn: dayOf(r.completedOn),
					importBatchId: batchId,
					createdByUserId: userId,
				})),
				skipDuplicates: true,
			})
		: { count: 0 };
	const programme = await oneProgramme(organisationId, programmeId);
	if (!programme) return refuse(404, m.AIS_TRAINING_NOT_FOUND);
	return [null, { batchId, imported: count, alreadyRecorded: rows.length - count, programme }];
}

/** Undoes one import: its rows go, the programme stays. */
export async function deleteImportBatch(organisationId: string, programmeId: string, batchId: string): Promise<Result<{ deleted: number }>> {
	const m = getMessage();
	if (!(await prisma.aisTrainingProgramme.findFirst({ where: { id: programmeId, organisationId }, select: { id: true } }))) return refuse(404, m.AIS_TRAINING_NOT_FOUND);
	const { count } = await prisma.aisTrainingCompletion.deleteMany({ where: { organisationId, programmeId, importBatchId: batchId } });
	if (!count) return refuse(404, m.AIS_IMPORT_NOT_FOUND);
	return [null, { deleted: count }];
}

// ------------------------------------------------------------------ Exhibit B

type AnswerRow = Prisma.NaicExhibitBAnswerGetPayload<object>;

const answerView = (row: AnswerRow): ExhibitBAnswer => ({
	documentRefs: storedDocumentRefs(row.documentRefs),
	evidenceRefs: storedEvidenceRefs(row.evidenceRefs),
	text: row.text,
	draft: row.draft,
	updatedAt: row.updatedAt.toISOString(),
	updatedByUserId: row.updatedByUserId,
});

export async function listAnswers(organisationId: string, form: ExhibitBForm): Promise<Map<string, ExhibitBAnswer>> {
	const rows = await prisma.naicExhibitBAnswer.findMany({ where: { organisationId, form }, take: 200 });
	return new Map(rows.map((r) => [r.itemId, answerView(r)]));
}

const CONFIG_RECORDS = {
	internal_audit: (ids: string[], organisationId: string) => prisma.internalAudit.findMany({ where: { id: { in: ids }, databaseConfig: { project: { organisationId } } }, select: { id: true } }),
	management_review: (ids: string[], organisationId: string) => prisma.managementReview.findMany({ where: { id: { in: ids }, databaseConfig: { project: { organisationId } } }, select: { id: true } }),
	finding: (ids: string[], organisationId: string) => prisma.complianceFinding.findMany({ where: { id: { in: ids }, databaseConfig: { project: { organisationId } } }, select: { id: true } }),
	intake_request: (ids: string[], organisationId: string) => prisma.aiIntakeRequest.findMany({ where: { id: { in: ids }, databaseConfig: { project: { organisationId } } }, select: { id: true } }),
	impact_assessment: (ids: string[], organisationId: string) => prisma.impactAssessment.findMany({ where: { id: { in: ids }, databaseConfig: { project: { organisationId } } }, select: { id: true } }),
	committee: (ids: string[], organisationId: string) => prisma.aisCommittee.findMany({ where: { id: { in: ids }, organisationId }, select: { id: true } }),
	training_programme: (ids: string[], organisationId: string) => prisma.aisTrainingProgramme.findMany({ where: { id: { in: ids }, organisationId }, select: { id: true } }),
	document: (ids: string[], organisationId: string) => prisma.aisProgramDocument.findMany({ where: { id: { in: ids }, organisationId }, select: { id: true } }),
} as const;

/** Every record an answer points at must be the organisation's own. */
async function referencesBelong(organisationId: string, input: AnswerInput): Promise<boolean> {
	const docIds = Array.from(new Set(input.documentRefs.map((d) => d.documentId)));
	if (docIds.length && (await CONFIG_RECORDS.document(docIds, organisationId)).length !== docIds.length) return false;
	const byKind = new Map<keyof typeof CONFIG_RECORDS, Set<string>>();
	for (const e of input.evidenceRefs) {
		if (!isEvidenceRecord(e.kind)) continue;
		const set = byKind.get(e.kind) ?? new Set<string>();
		set.add(e.ref);
		byKind.set(e.kind, set);
	}
	for (const [kind, ids] of Array.from(byKind.entries())) {
		const list = Array.from(ids);
		if ((await CONFIG_RECORDS[kind](list, organisationId)).length !== list.length) return false;
	}
	return true;
}

export async function saveAnswer(organisationId: string, input: AnswerInput, userId: string | null): Promise<Result<ExhibitBAnswer>> {
	if (!(await referencesBelong(organisationId, input))) return refuse(404, getMessage().NAIC_REFERENCE_NOT_FOUND);
	const data = {
		documentRefs: input.documentRefs as unknown as Prisma.InputJsonValue,
		evidenceRefs: input.evidenceRefs as unknown as Prisma.InputJsonValue,
		text: input.text,
		draft: input.draft,
		updatedByUserId: userId,
	};
	const row = await prisma.naicExhibitBAnswer.upsert({
		where: { organisationId_form_itemId: { organisationId, form: input.form, itemId: input.itemId } },
		create: { organisationId, form: input.form, itemId: input.itemId, ...data },
		update: data,
	});
	return [null, answerView(row)];
}
