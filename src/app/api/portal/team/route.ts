import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { auditPortal } from "@/lib/portal/audit";
import { portalError, portalJson, readJsonObject } from "@/lib/portal/http";
import { requestIp } from "@/lib/portal/sign-in";
import { invitePortalUser, listCustomerUsers, parseInvite } from "@/lib/portal/team";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — the customer's people.
// GET  /api/portal/team — everyone at the customer (owners and members).
// POST /api/portal/team { email, name?, role } — owners only: emails an invite.
// The invite link is emailed, never returned: an owner cannot accept an
// invitation in someone else's name.

export async function GET(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	try {
		return portalJson({ data: await listCustomerUsers(principal.customer.id) });
	} catch {
		return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	}
}

export async function POST(request: Request) {
	const [refused, principal] = await admitPortal(request, { owner: true });
	if (refused) return refused;
	const m = getMessage();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, input] = parseInvite(body);
	if (error || !input) return portalError(error as string, 400);
	const outcome = await invitePortalUser(principal.customer, input, principal.user.name || principal.user.email, requestIp(request));
	if (!outcome.ok) return portalError(outcome.reason === "already_member" ? m.PORTAL_TEAM_ALREADY_MEMBER : m.PORTAL_TEAM_UNAVAILABLE, 409);
	await auditPortal(request, principal, { action: "portal.user.invite", targetType: "portal_user", targetId: outcome.user.id, metadata: { role: outcome.user.role, emailed: outcome.emailed } });
	return portalJson({ data: { user: outcome.user, emailed: outcome.emailed } }, 201);
}
