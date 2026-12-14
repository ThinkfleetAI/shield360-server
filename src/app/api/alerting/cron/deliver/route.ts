import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { processDeliveries } from "@/lib/alerts/delivery";
// SHIELD: incidents — people paged by email, and escalations the fast cadence missed.
import { processIncidentPages } from "@/lib/incidents/pages";
import { runIncidentEscalations } from "@/lib/incidents/engine";
// SHIELD: automation workflows — queued runs, retries and expired approvals; the out-of-band worker's retry path.
import { processAutomationRuns } from "@/lib/automation/runner";

export const dynamic = "force-dynamic";

// POST /api/alerting/cron/deliver — the scheduled job: send queued alert
// notifications and retry the ones that failed. Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	// SHIELD: incidents. Neither may stop the alert notifications going out.
	const escalations = await runIncidentEscalations().catch(() => null);
	const delivery = await processDeliveries();
	const pages = await processIncidentPages().catch(() => null);
	const automation = await processAutomationRuns().catch(() => null);
	return Response.json({ ...delivery, incidentEscalations: escalations, incidentPages: pages, automation });
}
