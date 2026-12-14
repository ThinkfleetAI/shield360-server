import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { auditPortal } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { addCustomerMessage, parseMessageBody } from "@/lib/portal/support";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — POST /api/portal/tickets/[id]/messages { body }:
// a reply from the customer. Staff are emailed. Another customer's ticket is
// "not found".

type Context = { params: { id: string } | Promise<{ id: string }> };

const PER_HOUR = 120;

async function POSTRoute(request: Request, context: Context) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const m = getMessage();
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const text = parseMessageBody(body);
	if (!text) return portalError(m.PORTAL_TICKET_INVALID_BODY, 400);
	const limited = await getLimiter().consume(`portal:reply:${principal.user.id}`, PER_HOUR, 60 * 60 * 1000);
	if (!limited.allowed) return portalError(m.PORTAL_RATE_LIMITED, 429);
	const ticket = await addCustomerMessage(principal, id, text);
	if (!ticket) return portalNotFound();
	await auditPortal(request, principal, { action: "portal.ticket.reply", targetType: "support_ticket", targetId: ticket.id, metadata: { number: ticket.number } });
	return portalJson({ data: ticket }, 201);
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const POST = withResolvedParams(POSTRoute);
