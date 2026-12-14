import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import prisma from "@/lib/prisma";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { requestIp } from "@/lib/portal/sign-in";
import { invitePortalUser, parseInvite } from "@/lib/portal/team";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side — POST
// /api/admin/portal/customers/[id]/users { email, name?, role }: invites a
// person (usually the customer's first owner). When the email could not be
// sent, the answer carries the invite link for the super admin to pass on;
// the link is never logged or audited.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function handlePost(request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const m = getMessage();
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, input] = parseInvite(body);
	if (error || !input) return portalError(error as string, 400);
	const customer = await prisma.portalCustomer.findUnique({ where: { id } });
	if (!customer) return portalNotFound();
	const outcome = await invitePortalUser(customer, input, m.PORTAL_BRAND_STAFF, requestIp(request));
	if (!outcome.ok) return portalError(outcome.reason === "already_member" ? m.PORTAL_TEAM_ALREADY_MEMBER : m.PORTAL_TEAM_UNAVAILABLE, 409);
	await auditPortalAdmin(request, { action: "portal.user.invite", targetType: "portal_user", targetId: outcome.user.id, metadata: { portalCustomerId: id, role: outcome.user.role, emailed: outcome.emailed } });
	return portalJson({ data: { user: outcome.user, emailed: outcome.emailed, ...(outcome.emailed ? {} : { inviteLink: outcome.link }) } }, 201);
}

export const POST = withResolvedParams(withAudit(handlePost));
