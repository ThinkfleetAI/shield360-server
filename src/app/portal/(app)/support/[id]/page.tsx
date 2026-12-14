import { notFound } from "next/navigation";
import { PortalTicketThread } from "@/components/portal/support";
import { isPortalId } from "@/lib/portal/http";

// SHIELD: customer portal — one ticket (portal host: /support/<id>). The API
// answers "not found" for another customer's ticket.

export default async function PortalTicketPage(props: { params: Promise<{ id: string }> }) {
	// SHIELD: Next.js 15 — params arrive as a promise.
	const params = await props.params;
	if (!isPortalId(params.id)) notFound();
	return <PortalTicketThread ticketId={params.id} />;
}
