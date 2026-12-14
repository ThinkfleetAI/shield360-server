import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { decideAccessRequest, parseDecision } from "@/lib/portal/access-requests";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { requestIp } from "@/lib/portal/sign-in";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side — POST
// /api/admin/portal/access-requests/[id]
//   { action: "decline" }
//   { action: "approve", role?, customerId }               — invite to an existing customer
//   { action: "approve", role?, newCustomer: { name, slug } } — create the customer, then invite
// Approving invites the requester through the normal invite path; when the
// email could not be sent the answer carries the link for the super admin to
// pass on (never logged or audited). Every decision is audited.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function handlePost(request: Request, context: Context) {
	const [refused, admin] = await admitLicenseIssuer();
	if (refused) return refused;
	const m = getMessage();
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, decision] = parseDecision(body);
	if (error || !decision) return portalError(error as string, 400);

	const outcome = await decideAccessRequest(id, decision, admin, m.PORTAL_BRAND_STAFF, requestIp(request));
	if (!outcome.ok) {
		switch (outcome.reason) {
			case "not_found":
			case "customer_not_found":
				return portalNotFound();
			case "decided":
				return portalError(m.PORTAL_ADMIN_REQUEST_DECIDED, 409);
			case "slug_taken":
				return portalError(m.PORTAL_ADMIN_SLUG_TAKEN, 409);
			case "already_member":
				return portalError(m.PORTAL_TEAM_ALREADY_MEMBER, 409);
			default:
				return portalError(m.PORTAL_TEAM_UNAVAILABLE, 409);
		}
	}
	if (outcome.createdCustomer && outcome.customerId) {
		await auditPortalAdmin(request, { action: "portal.customer.create", targetType: "portal_customer", targetId: outcome.customerId, metadata: { accessRequestId: id } });
	}
	await auditPortalAdmin(request, {
		action: decision.action === "approve" ? "portal.access_request.approve" : "portal.access_request.decline",
		targetType: "portal_access_request",
		targetId: id,
		metadata: {
			...(outcome.customerId ? { portalCustomerId: outcome.customerId, newCustomer: outcome.createdCustomer } : {}),
			...(outcome.user ? { portalUserId: outcome.user.id, role: outcome.user.role, emailed: outcome.emailed === true } : {}),
		},
	});
	return portalJson({
		data: {
			request: outcome.request,
			...(outcome.user ? { user: outcome.user, emailed: outcome.emailed === true, ...(outcome.emailed ? {} : { inviteLink: outcome.link ?? null }) } : {}),
		},
	});
}

export const POST = withResolvedParams(withAudit(handlePost));
