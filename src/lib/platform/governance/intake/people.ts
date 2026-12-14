// SHIELD: AI intake — the people named in requests.
//
// A request names its requester and reviewer by user id (Shield360's own
// users) and, in free text, whoever someone typed: the purpose, use case,
// users or teams, justification, a reviewer's question and the answer, the
// owner, the conditions and a rejection reason. A person export includes
// every request whose free text names them, and every request they made
// (matched through their account's email); erasure clears the free text that
// names them and keeps the request, its decision and its steps. Events hold
// no free text.

import prisma from "@/lib/prisma";
import { textNames, type PersonIdentity } from "@/lib/platform/governance/inventory/records";

export const INTAKE_PERSON_FIELDS = ["purpose", "useCase", "users", "justification", "infoQuestion", "infoAnswer", "owner", "conditions", "rejectionReason"] as const;

/** Rows read at most; a register of requests, not telemetry. */
const MAX_ROWS = 20_000;

function searchable(identity: PersonIdentity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

type Row = Record<string, unknown> & { id: string; requesterUserId: string };

const SELECT = {
	id: true,
	databaseConfigId: true,
	requesterUserId: true,
	assetType: true,
	assetKey: true,
	name: true,
	vendor: true,
	status: true,
	createdAt: true,
	decidedAt: true,
	decisionExpiresAt: true,
	...Object.fromEntries(INTAKE_PERSON_FIELDS.map((f) => [f, true])),
} as Record<string, true>;

const names = (row: Row, identities: string[]) => INTAKE_PERSON_FIELDS.some((f) => textNames(String(row[f] ?? ""), identities));

/** The Shield360 accounts the identity's email addresses belong to. */
async function accountIds(identity: PersonIdentity): Promise<string[]> {
	const emails = Array.from(new Set(identity.emails.map((e) => e.trim().toLowerCase()).filter(Boolean)));
	if (!emails.length) return [];
	const users = await prisma.user.findMany({ where: { email: { in: emails, mode: "insensitive" } }, select: { id: true } });
	return users.map((u) => u.id);
}

/** The requests in these configs that the person made, or whose free text names them. */
export async function intakeRequestsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<Row[]> {
	const identities = searchable(identity);
	if (!configIds.length || (!identities.length && !identity.emails.length)) return [];
	const requesters = await accountIds(identity);
	const rows = (await prisma.aiIntakeRequest.findMany({ where: { databaseConfigId: { in: configIds } }, select: SELECT, take: MAX_ROWS })) as unknown as Row[];
	return rows.filter((r) => requesters.includes(r.requesterUserId) || (identities.length > 0 && names(r, identities)));
}

/** Clears every free-text field that names the person. Returns the requests changed. */
export async function eraseIntakeNamingPerson(configIds: string[], identity: PersonIdentity): Promise<number> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return 0;
	const rows = (await prisma.aiIntakeRequest.findMany({ where: { databaseConfigId: { in: configIds } }, select: SELECT, take: MAX_ROWS })) as unknown as Row[];
	let changed = 0;
	for (const row of rows) {
		const data: Record<string, string> = {};
		for (const f of INTAKE_PERSON_FIELDS) if (textNames(String(row[f] ?? ""), identities)) data[f] = "";
		if (!Object.keys(data).length) continue;
		await prisma.aiIntakeRequest.update({ where: { id: row.id }, data });
		changed += 1;
	}
	return changed;
}
