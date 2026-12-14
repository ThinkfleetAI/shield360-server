import prisma from "@/lib/prisma";
import { AUDITOR_ROLE_KEY } from "@/lib/rbac/catalog";

// SHIELD: who did a step in a governance record, by name. Records keep the
// actor's user id; a screen shows the person's name (else their email). An
// Auditor is shown no names at all, as the AI intake screens withhold them:
// the screen says "a member of the organisation" for every step instead.

const MAX_IDS = 500;

/** Whether the caller is an Auditor, from the principal the route resolved. */
export function isAuditorPrincipal(principal: { roleKey?: string; auditor?: unknown } | null | undefined): boolean {
	return !!principal && (principal.roleKey === AUDITOR_ROLE_KEY || !!principal.auditor);
}

/** Display names of the users given, by id: their name, else their email. Empty for an Auditor. */
export async function userNames(ids: (string | null | undefined)[], options: { auditor: boolean }): Promise<Record<string, string>> {
	const wanted = Array.from(new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))).slice(0, MAX_IDS);
	if (options.auditor || !wanted.length) return {};
	let users: { id: string; name: string | null; email: string | null }[] = [];
	try {
		users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, email: true } });
	} catch {
		// Names are a courtesy: the record still reads, with "a member of the organisation".
		return {};
	}
	return Object.fromEntries(users.map((u) => [u.id, (u.name || u.email || "").slice(0, 120)]).filter(([, name]) => name));
}
