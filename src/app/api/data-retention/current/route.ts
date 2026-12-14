import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getOrganisationRetention } from "@/lib/platform/retention/store";
import { currentRetention, NO_STORE, placeCaller, retentionError } from "@/lib/platform/retention/routes";
import { withModuleAccess } from "@/lib/modules/enforcement";

export const dynamic = "force-dynamic";

// SHIELD: data retention — whether the caller's current environment stores
// content, for the header indicator and the notice. Any signed-in member of
// the organisation may ask: it says what is stored about the environment
// they are looking at, not what anyone sent.

async function moduleGatedGET(request: Request) {
	try {
		const { organisationId } = await placeCaller(request);
		const [, tenantId] = await resolveCollectorTenant(request).catch(() => ["error", null] as [string, null]);
		const organisation = await getOrganisationRetention(organisationId);
		// The environment must be the organisation's; anything else reads as none.
		const prisma = (await import("@/lib/prisma")).default;
		const config = tenantId
			? await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } })
			: null;
		const own = config?.project?.organisationId === organisationId ? tenantId : null;
		return Response.json({ data: await currentRetention(own, organisation.noticeSince) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const GET = withModuleAccess(moduleGatedGET);
