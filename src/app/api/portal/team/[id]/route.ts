import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { auditPortal } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { parseUserUpdate, updatePortalUser } from "@/lib/portal/team";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — PATCH /api/portal/team/[id] { role?, status? }:
// owners change a person's role or disable them (which signs them out). Not
// themselves, and never the last active owner. Someone at another customer is
// "not found".

type Context = { params: { id: string } | Promise<{ id: string }> };

async function PATCHRoute(request: Request, context: Context) {
	const [refused, principal] = await admitPortal(request, { owner: true });
	if (refused) return refused;
	const m = getMessage();
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, update] = parseUserUpdate(body);
	if (error || !update) return portalError(error as string, 400);
	const outcome = await updatePortalUser(principal.customer.id, id, update, principal.user.id);
	if (!outcome.ok) {
		if (outcome.reason === "not_found") return portalNotFound();
		return portalError(outcome.reason === "self" ? m.PORTAL_TEAM_NOT_SELF : m.PORTAL_TEAM_LAST_OWNER, 409);
	}
	await auditPortal(request, principal, { action: "portal.user.update", targetType: "portal_user", targetId: outcome.user.id, metadata: { role: update.role, status: update.status } });
	return portalJson({ data: outcome.user });
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const PATCH = withResolvedParams(PATCHRoute);
