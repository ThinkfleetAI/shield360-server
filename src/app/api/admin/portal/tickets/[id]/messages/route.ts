import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { addStaffMessage, parseMessageBody } from "@/lib/portal/support";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side — POST
// /api/admin/portal/tickets/[id]/messages { body, internal? }: a staff reply
// (emailed to the customer's people on the ticket) or an internal note
// (staff only: never returned to the portal, never emailed).

type Context = { params: { id: string } | Promise<{ id: string }> };

async function handlePost(request: Request, context: Context) {
	const [refused, admin] = await admitLicenseIssuer();
	if (refused) return refused;
	const m = getMessage();
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const text = parseMessageBody(body);
	if (!text) return portalError(m.PORTAL_TICKET_INVALID_BODY, 400);
	if (body.internal !== undefined && typeof body.internal !== "boolean") return portalError(m.PORTAL_INVALID_JSON, 400);
	const internal = body.internal === true;
	const ticket = await addStaffMessage(admin.id, id, text, internal);
	if (!ticket) return portalNotFound();
	await auditPortalAdmin(request, { action: internal ? "portal.ticket.note" : "portal.ticket.reply", targetType: "support_ticket", targetId: ticket.id, metadata: { number: ticket.number } });
	return portalJson({ data: ticket }, 201);
}

export const POST = withResolvedParams(withAudit(handlePost));
