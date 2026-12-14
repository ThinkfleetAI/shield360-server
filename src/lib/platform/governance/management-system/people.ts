// SHIELD: internal audits and management reviews — the people named in them.
//
// People are named by user id (lead auditor, attendees, who moved each step:
// Shield360's own users) and, in free text, by whatever someone typed: an
// audit's title, scope, criteria, lead auditor's name, override reason and
// summary; a conclusion's note; a review's title, external attendees and the
// reviewers' notes; an action's description and owner. A person export
// includes every record whose free text names them; erasure clears those
// fields (a title becomes a neutral one, an external attendee is dropped) and
// keeps the record, signed-off reviews included. The input pack holds no free
// text (input-pack.ts), so it needs nothing.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { textNames, type PersonIdentity } from "@/lib/platform/governance/inventory/records";

const AUDIT_FIELDS = ["title", "scope", "criteria", "leadAuditorName", "independenceOverrideReason", "summary"] as const;
const CONCLUSION_FIELDS = ["note"] as const;
const REVIEW_FIELDS = ["title", "issuesChanges", "interestedParties", "improvementOpportunities"] as const;
const ACTION_FIELDS = ["description", "owner"] as const;

/** Rows read per table at most; these are short registers, not telemetry. */
const MAX_ROWS = 20_000;

function searchable(identity: PersonIdentity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

const select = (fields: readonly string[], extra: Record<string, true> = {}) => ({ id: true, databaseConfigId: true, ...extra, ...Object.fromEntries(fields.map((f) => [f, true])) });

type Row = Record<string, unknown> & { id: string };
const names = (row: Row, fields: readonly string[], identities: string[]) => fields.some((f) => textNames(String(row[f] ?? ""), identities));
const namesExternal = (row: Row, identities: string[]) => ((row.externalAttendees as string[] | undefined) ?? []).some((n) => textNames(n, identities));

export async function internalAuditsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<Row[]> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const rows = (await prisma.internalAudit.findMany({ where: { databaseConfigId: { in: configIds } }, select: select(AUDIT_FIELDS, { status: true, plannedDate: true }), take: MAX_ROWS })) as Row[];
	return rows.filter((r) => names(r, AUDIT_FIELDS, identities));
}

export async function auditConclusionsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<Row[]> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const rows = (await prisma.internalAuditConclusion.findMany({
		where: { databaseConfigId: { in: configIds }, NOT: { note: "" } },
		select: select(CONCLUSION_FIELDS, { auditId: true, controlId: true, conclusion: true }),
		take: MAX_ROWS,
	})) as Row[];
	return rows.filter((r) => names(r, CONCLUSION_FIELDS, identities));
}

export async function managementReviewsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<Row[]> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const rows = (await prisma.managementReview.findMany({
		where: { databaseConfigId: { in: configIds } },
		select: select(REVIEW_FIELDS, { status: true, meetingDate: true, externalAttendees: true }),
		take: MAX_ROWS,
	})) as Row[];
	return rows.filter((r) => names(r, REVIEW_FIELDS, identities) || namesExternal(r, identities));
}

export async function reviewActionsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<Row[]> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const rows = (await prisma.managementReviewAction.findMany({
		where: { databaseConfigId: { in: configIds } },
		select: select(ACTION_FIELDS, { reviewId: true, status: true, dueDate: true }),
		take: MAX_ROWS,
	})) as Row[];
	return rows.filter((r) => names(r, ACTION_FIELDS, identities));
}

function cleared(row: Row, fields: readonly string[], identities: string[], neutralTitle: string): Record<string, string> {
	const data: Record<string, string> = {};
	for (const f of fields) if (textNames(String(row[f] ?? ""), identities)) data[f] = f === "title" ? neutralTitle : "";
	return data;
}

/** Clears every free-text field that names the person. Returns the records changed, by table. */
export async function eraseManagementSystemNamingPerson(
	configIds: string[],
	identity: PersonIdentity
): Promise<{ internalAudits: number; auditConclusions: number; managementReviews: number; reviewActions: number }> {
	const identities = searchable(identity);
	const out = { internalAudits: 0, auditConclusions: 0, managementReviews: 0, reviewActions: 0 };
	if (!identities.length || !configIds.length) return out;
	const neutral = getMessage().MS_TITLE_ERASED;
	for (const row of await internalAuditsNamingPerson(configIds, identity)) {
		await prisma.internalAudit.update({ where: { id: row.id }, data: cleared(row, AUDIT_FIELDS, identities, neutral) });
		out.internalAudits += 1;
	}
	for (const row of await auditConclusionsNamingPerson(configIds, identity)) {
		await prisma.internalAuditConclusion.update({ where: { id: row.id }, data: cleared(row, CONCLUSION_FIELDS, identities, neutral) });
		out.auditConclusions += 1;
	}
	for (const row of await managementReviewsNamingPerson(configIds, identity)) {
		const data: Record<string, unknown> = cleared(row, REVIEW_FIELDS, identities, neutral);
		const external = (row.externalAttendees as string[] | undefined) ?? [];
		const kept = external.filter((n) => !textNames(n, identities));
		if (kept.length !== external.length) data.externalAttendees = kept;
		await prisma.managementReview.update({ where: { id: row.id }, data });
		out.managementReviews += 1;
	}
	for (const row of await reviewActionsNamingPerson(configIds, identity)) {
		await prisma.managementReviewAction.update({ where: { id: row.id }, data: cleared(row, ACTION_FIELDS, identities, neutral) });
		out.reviewActions += 1;
	}
	return out;
}
