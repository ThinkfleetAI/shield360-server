import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import getMessage from "@/constants/messages";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { parseUserUpdate, updatePortalUser } from "@/lib/portal/team";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side — PATCH
// /api/admin/portal/customers/[id]/users/[userId] { role?, status? }.

type Context = { params: { id: string; userId: string } | Promise<{ id: string; userId: string }> };

async function handlePatch(request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id, userId } = await context.params;
	if (!isPortalId(id) || !isPortalId(userId)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, update] = parseUserUpdate(body);
	if (error || !update) return portalError(error as string, 400);
	const outcome = await updatePortalUser(id, userId, update, null);
	if (!outcome.ok) {
		if (outcome.reason === "not_found") return portalNotFound();
		return portalError(getMessage().PORTAL_TEAM_LAST_OWNER, 409);
	}
	await auditPortalAdmin(request, { action: "portal.user.update", targetType: "portal_user", targetId: userId, metadata: { portalCustomerId: id, role: update.role, status: update.status } });
	return portalJson({ data: outcome.user });
}

export const PATCH = withResolvedParams(withAudit(handlePatch));
