import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { auditPortal } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { getCustomerTicket, setCustomerTicketOpen } from "@/lib/portal/support";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — one ticket of the signed-in customer.
// GET   /api/portal/tickets/[id] — the thread, without staff internal notes.
// PATCH /api/portal/tickets/[id] { open: boolean } — close or reopen.
// Another customer's ticket is "not found".

type Context = { params: { id: string } | Promise<{ id: string }> };

async function GETRoute(request: Request, context: Context) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const ticket = await getCustomerTicket(principal.customer.id, id).catch(() => undefined);
	if (ticket === undefined) return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	if (!ticket) return portalNotFound();
	return portalJson({ data: ticket });
}

async function PATCHRoute(request: Request, context: Context) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	if (typeof body.open !== "boolean") return portalError(getMessage().PORTAL_INVALID_JSON, 400);
	const ticket = await setCustomerTicketOpen(principal.customer.id, id, body.open);
	if (!ticket) return portalNotFound();
	await auditPortal(request, principal, { action: body.open ? "portal.ticket.reopen" : "portal.ticket.close", targetType: "support_ticket", targetId: ticket.id, metadata: { number: ticket.number } });
	return portalJson({ data: ticket });
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const PATCH = withResolvedParams(PATCHRoute);
