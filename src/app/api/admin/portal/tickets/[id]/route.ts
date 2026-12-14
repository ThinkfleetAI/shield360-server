import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { getStaffTicket, parseStaffTicketUpdate, updateStaffTicket } from "@/lib/portal/support";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side.
// GET   /api/admin/portal/tickets/[id] — the whole thread, internal notes included.
// PATCH /api/admin/portal/tickets/[id] { status?, priority?, assignedToUserId? }
//       — a status change emails the customer's people on the ticket.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function GETRoute(_request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const ticket = await getStaffTicket(id).catch(() => undefined);
	if (ticket === undefined) return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	if (!ticket) return portalNotFound();
	return portalJson({ data: ticket });
}

async function handlePatch(request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, update] = parseStaffTicketUpdate(body);
	if (error || !update) return portalError(error as string, 400);
	const ticket = await updateStaffTicket(id, update);
	if (!ticket) return portalNotFound();
	await auditPortalAdmin(request, {
		action: "portal.ticket.update",
		targetType: "support_ticket",
		targetId: ticket.id,
		metadata: { number: ticket.number, status: update.status, priority: update.priority, assignedToUserId: update.assignedToUserId ?? undefined },
	});
	return portalJson({ data: ticket });
}

export const PATCH = withResolvedParams(withAudit(handlePatch));

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
