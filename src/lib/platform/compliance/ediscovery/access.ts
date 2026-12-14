import prisma from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { getDBConfigByUser } from "@/lib/db-config";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { ID_PATTERN } from "@/lib/platform/compliance/ediscovery/criteria";

// SHIELD: eDiscovery — who is asking, and which cases they may open.
//
// A case belongs to one environment (database config) of one organisation,
// as its legal holds do. The route checks the permission (withRouteAccess);
// this resolves the signed-in person, their environment, and confirms the
// environment is their organisation's. Then:
//
//   ediscovery.manage   opens every case in the environment
//   otherwise           only the cases the person is a member of
//
// A case outside the caller's environment is not found, whatever its id.

export type EdiscoveryActor = {
	organisationId: string;
	tenantId: string;
	userId: string;
	email?: string;
	can(key: "ediscovery.view" | "ediscovery.review" | "ediscovery.manage" | "ediscovery.export"): boolean;
};

export async function ediscoveryActor(request?: Request): Promise<EdiscoveryActor | null> {
	const user = await getCurrentUser();
	if (!user) return null;
	const { currentPrincipal, allows } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return null;
	const config = (await getDBConfigByUser(true).catch(() => null)) as { id?: string } | null;
	if (!isValidTenantId(config?.id)) return null;
	const owned = await prisma.databaseConfig.findUnique({
		where: { id: config!.id },
		select: { project: { select: { organisationId: true } } },
	});
	if (owned?.project?.organisationId !== principal.organisationId) return null;
	const grants = principal.permissions;
	return {
		organisationId: principal.organisationId,
		tenantId: config!.id as string,
		userId: user.id,
		email: user.email || undefined,
		can: (key) => allows(grants, key),
	};
}

/** Where clause for the cases an actor may open. */
export function visibleCases(actor: EdiscoveryActor) {
	const base = { organisationId: actor.organisationId, databaseConfigId: actor.tenantId };
	return actor.can("ediscovery.manage") ? base : { ...base, members: { some: { userId: actor.userId } } };
}

/** The case, when the actor may open it. */
export async function openCase(actor: EdiscoveryActor, caseId: unknown) {
	if (typeof caseId !== "string" || !ID_PATTERN.test(caseId)) return null;
	return prisma.ediscoveryCase.findFirst({ where: { id: caseId, ...visibleCases(actor) } });
}

export type OpenedCase = NonNullable<Awaited<ReturnType<typeof openCase>>>;

/** The ids of the legal holds a case owns, in the actor's environment. */
export async function caseHoldIds(c: { id: string; databaseConfigId: string }): Promise<string[]> {
	const links = await prisma.ediscoveryCaseHold.findMany({ where: { caseId: c.id }, select: { holdId: true } });
	if (!links.length) return [];
	const holds = await prisma.legalHold.findMany({
		where: { id: { in: links.map((l) => l.holdId) }, databaseConfigId: c.databaseConfigId },
		select: { id: true },
	});
	return holds.map((h) => h.id);
}
