// SHIELD: transports — who is asking, and where.
//
// The project is the one of the caller's current environment (their database
// config, checked by the route wrapper), never one named in the request. An
// Auditor reads only the transports into or out of their one environment and
// sees user ids rather than names.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { AUDITOR_ROLE_KEY } from "@/lib/rbac/catalog";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import type { Scope } from "./records";
import type { Actor } from "./workflow";

export type TransportCaller = Actor & { auditor: boolean; scope: Scope; databaseConfigId: string };

export async function transportCaller(request: Request): Promise<[Response, null] | [null, TransportCaller]> {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return [denied, null];
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return [Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 }), null];
	const config = await prisma.databaseConfig.findUnique({ where: { id: session.databaseConfigId }, select: { projectId: true, project: { select: { organisationId: true } } } });
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		return [Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 403 }), null];
	}
	const auditor = principal.roleKey === AUDITOR_ROLE_KEY;
	const perms = principal.permissions;
	return [
		null,
		{
			userId: session.userId,
			canManage: !auditor && allows(perms, "transports.manage"),
			canRequest: !auditor && allows(perms, "transports.request"),
			auditor,
			databaseConfigId: session.databaseConfigId,
			scope: { organisationId: principal.organisationId, projectId: config.projectId, onlyDatabaseConfigId: auditor ? session.databaseConfigId : null },
		},
	];
}

/** Display names of the users given, by id: their name, else their email. Empty for an Auditor. */
export async function userNames(ids: (string | null | undefined)[], caller: { auditor: boolean }): Promise<Record<string, string>> {
	const wanted = Array.from(new Set(ids.filter((v): v is string => !!v))).slice(0, 500);
	if (caller.auditor || !wanted.length) return {};
	const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, email: true } }).catch(() => []);
	return Object.fromEntries(users.map((u) => [u.id, (u.name || u.email || "").slice(0, 120)]));
}
