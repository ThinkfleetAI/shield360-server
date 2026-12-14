import { isDemoOrganisationId } from "@/lib/demo/config";
import type { AlertView } from "@/lib/alerts/shared";

/**
 * How an alert's notifications went. The demo organisation never sends
 * (delivery.ts skips it), so there a skipped notification is the expected
 * state, not a failure; everywhere else skipped still counts as not delivered.
 */
export function deliverySummary(organisationId: string, deliveries: { status: string }[]): AlertView["deliveries"] {
	const demo = isDemoOrganisationId(organisationId);
	const skipped = deliveries.filter((d) => d.status === "skipped").length;
	return {
		sent: deliveries.filter((d) => d.status === "sent").length,
		pending: deliveries.filter((d) => d.status === "pending").length,
		failed: deliveries.filter((d) => d.status === "failed").length + (demo ? 0 : skipped),
		// SHIELD: an alert with no channel routed (the weekly briefing) is off in the demo too.
		offInDemo: demo ? (deliveries.length ? skipped : 1) : 0,
	};
}
