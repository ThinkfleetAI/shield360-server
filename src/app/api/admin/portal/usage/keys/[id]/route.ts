import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalJson, portalNotFound } from "@/lib/portal/http";
import { resetUsageKey } from "@/lib/portal/usage";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: usage reporting — DELETE /api/admin/portal/usage/keys/[id]: forget
// the usage report key pinned for one registered install (`id` is the portal
// deployment's record id), so the next report or statement pins its key. For
// an install that was reinstalled and lost its key. Platform administrators
// only; audited with the old key's fingerprint.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function handleDelete(request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const reset = await resetUsageKey(id);
	if (!reset) return portalNotFound();
	await auditPortalAdmin(request, {
		action: "portal.usage.key.reset",
		targetType: "portal_deployment",
		targetId: id,
		metadata: { deploymentId: reset.deploymentId, portalCustomerId: reset.customerId, fingerprint: reset.fingerprint },
	});
	return portalJson({ data: { reset: true } });
}

export const DELETE = withResolvedParams(withAudit(handleDelete));
