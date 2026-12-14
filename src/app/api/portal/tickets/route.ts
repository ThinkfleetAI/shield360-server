import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { auditPortal } from "@/lib/portal/audit";
import { portalError, portalJson, readJsonObject } from "@/lib/portal/http";
import { createCustomerTicket, listCustomerTickets, parseNewTicket } from "@/lib/portal/support";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — support tickets of the signed-in customer.
// GET  /api/portal/tickets
// POST /api/portal/tickets { subject, category, priority, body, deploymentId? }

const NEW_PER_HOUR = 20;

export async function GET(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	try {
		return portalJson({ data: await listCustomerTickets(principal.customer.id) });
	} catch {
		return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	}
}

export async function POST(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const m = getMessage();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, input] = parseNewTicket(body);
	if (error || !input) return portalError(error as string, 400);
	const limited = await getLimiter().consume(`portal:ticket:${principal.user.id}`, NEW_PER_HOUR, 60 * 60 * 1000);
	if (!limited.allowed) return portalError(m.PORTAL_RATE_LIMITED, 429);
	const outcome = await createCustomerTicket(principal, input);
	if (!outcome.ok) return portalError(m.PORTAL_TICKET_INVALID_DEPLOYMENT, 400);
	await auditPortal(request, principal, {
		action: "portal.ticket.create",
		targetType: "support_ticket",
		targetId: outcome.ticket.id,
		metadata: { number: outcome.ticket.number, category: outcome.ticket.category, priority: outcome.ticket.priority },
	});
	return portalJson({ data: outcome.ticket }, 201);
}
