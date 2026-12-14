// SHIELD: security cases — a person's data in cases and review items.
//
// A case or review item is about someone by a keyed hash of their name in
// its environment (subjects.ts), so the person's rows are found by hashing
// each of their names and emails the same way. A person export lists those
// rows (never the sealed name). Erasure clears the subject — the hash and the
// sealed name — and any case text or comment that names them; the case, its
// evidence ids, its steps and the review outcome stay.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { textNames, type PersonIdentity } from "@/lib/platform/governance/inventory/records";
import { subjectHash } from "./subjects";
import { SUBJECT_TYPES } from "./types";

const identitiesOf = (identity: PersonIdentity) => Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));

/** Every hash the person's names and emails take, in each environment. */
export function subjectHashesFor(configIds: string[], identity: PersonIdentity): string[] {
	const out = new Set<string>();
	for (const id of configIds) for (const type of SUBJECT_TYPES) for (const value of identitiesOf(identity)) out.add(subjectHash(id, type, value));
	return Array.from(out);
}

export const PERSON_CASE_FIELDS = { id: true, databaseConfigId: true, title: true, severity: true, status: true, source: true, subjectType: true, createdAt: true, updatedAt: true, closedAt: true } as const;
export const PERSON_REVIEW_FIELDS = { id: true, databaseConfigId: true, source: true, occurredAt: true, subjectType: true, status: true, outcome: true, reviewedAt: true, createdAt: true } as const;

/** The cases about the person, or whose text names them. */
export async function casesAboutPerson(configIds: string[], identity: PersonIdentity) {
	const ids = identitiesOf(identity);
	if (!configIds.length || !ids.length) return [];
	const hashes = subjectHashesFor(configIds, identity);
	const rows = await prisma.securityCase.findMany({
		where: {
			databaseConfigId: { in: configIds },
			OR: [{ subjectHash: { in: hashes } }, ...ids.flatMap((v) => [{ description: { contains: v, mode: "insensitive" as const } }, { resolution: { contains: v, mode: "insensitive" as const } }, { title: { contains: v, mode: "insensitive" as const } }])],
		},
		select: { ...PERSON_CASE_FIELDS, subjectHash: true, description: true, resolution: true },
	});
	const wanted = new Set(hashes);
	return rows
		.filter((r) => (r.subjectHash && wanted.has(r.subjectHash)) || textNames(r.title, ids) || textNames(r.description, ids) || textNames(r.resolution, ids))
		.map((r) => Object.fromEntries(Object.keys(PERSON_CASE_FIELDS).map((k) => [k, (r as Record<string, unknown>)[k]])));
}

/** The review items about the person. */
export async function reviewItemsAboutPerson(configIds: string[], identity: PersonIdentity) {
	if (!configIds.length || !identitiesOf(identity).length) return [];
	return prisma.reviewItem.findMany({ where: { databaseConfigId: { in: configIds }, subjectHash: { in: subjectHashesFor(configIds, identity) } }, select: PERSON_REVIEW_FIELDS });
}

/** Clears the person from cases, their comments and review items. Returns how many cases and items changed. */
export async function eraseCasesAboutPerson(configIds: string[], identity: PersonIdentity): Promise<{ securityCases: number; reviewItems: number }> {
	const ids = identitiesOf(identity);
	if (!configIds.length || !ids.length) return { securityCases: 0, reviewItems: 0 };
	const hashes = subjectHashesFor(configIds, identity);
	const m = getMessage();
	const cleared = { subjectType: null, subjectHash: null, subjectSealed: null };
	const bySubject = await prisma.securityCase.updateMany({ where: { databaseConfigId: { in: configIds }, subjectHash: { in: hashes } }, data: cleared });
	const items = await prisma.reviewItem.updateMany({ where: { databaseConfigId: { in: configIds }, subjectHash: { in: hashes } }, data: cleared });
	// Text a person typed that names them: the case's own fields, and comments.
	let byText = 0;
	const named = await prisma.securityCase.findMany({
		where: { databaseConfigId: { in: configIds }, OR: ids.flatMap((v) => [{ title: { contains: v, mode: "insensitive" as const } }, { description: { contains: v, mode: "insensitive" as const } }, { resolution: { contains: v, mode: "insensitive" as const } }]) },
		select: { id: true, title: true, description: true, resolution: true },
	});
	for (const row of named) {
		const data: Record<string, string> = {};
		if (textNames(row.title, ids)) data.title = m.CASE_TITLE_ERASED;
		if (textNames(row.description, ids)) data.description = "";
		if (textNames(row.resolution, ids)) data.resolution = "";
		if (!Object.keys(data).length) continue;
		await prisma.securityCase.update({ where: { id: row.id }, data });
		byText += 1;
	}
	const comments = await prisma.securityCaseEvent.findMany({
		where: { databaseConfigId: { in: configIds }, action: "comment", OR: ids.map((v) => ({ body: { contains: v, mode: "insensitive" as const } })) },
		select: { id: true, body: true },
	});
	for (const c of comments) if (textNames(c.body, ids)) await prisma.securityCaseEvent.update({ where: { id: c.id }, data: { body: m.CASE_COMMENT_ERASED } });
	// SHIELD: AI investigator — a question asked of it is free text too.
	const questions = await prisma.analystCaseInvestigation.findMany({
		where: { databaseConfigId: { in: configIds }, OR: ids.map((v) => ({ question: { contains: v, mode: "insensitive" as const } })) },
		select: { id: true, question: true },
	});
	for (const q of questions) if (textNames(q.question, ids)) await prisma.analystCaseInvestigation.update({ where: { id: q.id }, data: { question: m.CASE_COMMENT_ERASED } });
	return { securityCases: bySubject.count + byText, reviewItems: items.count };
}
