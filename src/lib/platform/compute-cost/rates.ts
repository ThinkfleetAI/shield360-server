import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";
import type { RateOverride } from "./shared";

// SHIELD: compute cost — a project's own rate and bill project per cluster
// (and for SERVERS_KEY), kept per database config: the project's data, like
// everything else on Costs → Compute.

export class ComputeRouteError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

export type ComputeCaller = { organisationId: string; databaseConfigId: string; userId: string | null; canManage: boolean };

/**
 * Who is asking, for which of their project's database configs, and whether
 * they may change its rates (costs.manage on that project). The config is
 * the caller's current one, and must belong to their organisation.
 */
export async function computeCaller(request: Request): Promise<ComputeCaller> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new ComputeRouteError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new ComputeRouteError(m.NO_ORGANISATION_SELECTED, 403);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		const unauthorised = tenantErr === "Unauthorized";
		throw new ComputeRouteError(unauthorised ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, unauthorised ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } });
	if (config?.project?.organisationId !== principal.organisationId) throw new ComputeRouteError(m.PROJECT_ACCESS_REQUIRED, 403);
	return {
		organisationId: principal.organisationId,
		databaseConfigId: tenantId,
		userId: principal.userId ?? null,
		canManage: allowsOrganisationWide({ permissions: principal.permissions }, "costs.manage"),
	};
}

export async function getComputeRates(databaseConfigId: string): Promise<RateOverride[]> {
	const rows = await prisma.computeClusterRate.findMany({ where: { databaseConfigId }, orderBy: { cluster: "asc" } }).catch(() => []);
	return rows.map((r) => ({ cluster: r.cluster, cpuCoreHour: r.cpuCoreHour, memGiBHour: r.memGiBHour, billProject: r.billProject }));
}

/** What a change would leave: a row with nothing set is removed rather than kept empty. */
export async function saveComputeRate(databaseConfigId: string, value: RateOverride, userId: string | null): Promise<RateOverride | null> {
	const where = { databaseConfigId_cluster: { databaseConfigId, cluster: value.cluster } };
	if (value.cpuCoreHour === null && value.memGiBHour === null && value.billProject === null) {
		await prisma.computeClusterRate.deleteMany({ where: { databaseConfigId, cluster: value.cluster } });
		return null;
	}
	const data = { cpuCoreHour: value.cpuCoreHour, memGiBHour: value.memGiBHour, billProject: value.billProject, updatedByUserId: userId };
	await prisma.computeClusterRate.upsert({ where, create: { databaseConfigId, cluster: value.cluster, ...data }, update: data });
	return value;
}
