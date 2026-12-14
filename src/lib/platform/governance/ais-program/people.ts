// SHIELD: NAIC AIS Program — a person's imported training completions, for a
// person export and for erasure (lib/offboarding/person-records.ts). A
// completion is the person's when its email is one of theirs, or its name is
// one of their names (case-insensitively). Only the organisation's own rows.

import prisma from "@/lib/prisma";
import type { PersonIdentity } from "@/lib/platform/governance/inventory/records";

function whereOf(organisationId: string, identity: PersonIdentity) {
	const emails = Array.from(new Set(identity.emails.map((e) => e.trim().toLowerCase()).filter(Boolean)));
	const names = Array.from(new Set([...identity.names, ...identity.emails].map((n) => n.trim()).filter(Boolean)));
	if (!emails.length && !names.length) return null;
	return {
		organisationId,
		OR: [...(emails.length ? [{ email: { in: emails } }] : []), ...(names.length ? [{ person: { in: names, mode: "insensitive" as const } }] : [])],
	};
}

export async function trainingCompletionsOfPerson(organisationId: string, identity: PersonIdentity) {
	const where = whereOf(organisationId, identity);
	if (!where) return [];
	return prisma.aisTrainingCompletion.findMany({
		where,
		select: { id: true, programmeId: true, person: true, email: true, completedOn: true, importBatchId: true, createdAt: true },
		take: 10_000,
	});
}

export async function eraseTrainingCompletionsOfPerson(organisationId: string, identity: PersonIdentity): Promise<number> {
	const where = whereOf(organisationId, identity);
	if (!where) return 0;
	const { count } = await prisma.aisTrainingCompletion.deleteMany({ where });
	return count;
}
