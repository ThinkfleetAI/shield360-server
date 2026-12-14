import getMessage from "@/constants/messages";
import { platformAdminUserIds, platformAdmins } from "@/lib/access/platform-admin";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import prisma from "@/lib/prisma";
import { portalError, portalJson } from "@/lib/portal/http";
import { listAllTickets, parseTicketFilters } from "@/lib/portal/support";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side (Settings → Super admin →
// Support inbox) — GET /api/admin/portal/tickets?status=&priority=&customerId=&assignedToUserId=
// Every customer's tickets, and the staff they can be assigned to (the
// platform administrators who have signed in).

export async function GET(request: Request) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const m = getMessage();
	const filters = parseTicketFilters(new URL(request.url).searchParams);
	if (!filters) return portalError(m.PORTAL_TICKET_INVALID_FILTER, 400);
	try {
		const emails = Array.from(platformAdmins());
		const ids = Array.from(platformAdminUserIds());
		const [tickets, staff, customers] = await Promise.all([
			listAllTickets(filters),
			emails.length || ids.length ? prisma.user.findMany({ where: { OR: [{ email: { in: emails } }, { id: { in: ids } }] }, select: { id: true, email: true, name: true } }) : Promise.resolve([]),
			prisma.portalCustomer.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" }, take: 1000 }),
		]);
		return portalJson({ data: { tickets, staff: staff.map((s) => ({ id: s.id, label: s.name || s.email || s.id })), customers } });
	} catch {
		return portalError(m.PORTAL_LOAD_FAILED, 500);
	}
}
