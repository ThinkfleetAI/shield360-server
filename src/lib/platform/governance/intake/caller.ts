// SHIELD: AI intake — who is asking, for the routes.
//
// Everyone who may read requests reads their own. Reviewers (intake.manage)
// and those who read the compliance views (compliance.read: compliance
// officers, Auditors) read every request of the environment. Names of the
// requester and reviewer (Shield360's own users) are resolved for the
// organisation's members; an Auditor sees user ids only.

import prisma from "@/lib/prisma";
import { AUDITOR_ROLE_KEY } from "@/lib/rbac/catalog";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import type { Actor } from "./workflow";

export type IntakeCaller = Actor & { readsAll: boolean; canSubmit: boolean; auditor: boolean };

export async function intakeCaller(request: Request, userId: string | null): Promise<IntakeCaller | null> {
	const principal = await currentPrincipal(request);
	const id = userId ?? principal?.userId ?? null;
	if (!principal || !id) return null;
	const perms = principal.permissions;
	const canReview = allows(perms, "intake.manage");
	return {
		userId: id,
		canReview,
		canSubmit: allows(perms, "intake.submit"),
		readsAll: canReview || allows(perms, "compliance.read"),
		auditor: principal.roleKey === AUDITOR_ROLE_KEY,
	};
}

/** Display names of the users given, by id: their name, else their email. Empty for an Auditor. */
export async function userNames(ids: (string | null | undefined)[], caller: IntakeCaller): Promise<Record<string, string>> {
	const wanted = Array.from(new Set(ids.filter((v): v is string => !!v))).slice(0, 500);
	if (caller.auditor || !wanted.length) return {};
	const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, email: true } }).catch(() => []);
	return Object.fromEntries(users.map((u) => [u.id, (u.name || u.email || "").slice(0, 120)]));
}
