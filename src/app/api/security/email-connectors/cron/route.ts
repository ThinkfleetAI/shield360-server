import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runConnectorSync } from "@/lib/security/email-safety/connectors/sync";

export const dynamic = "force-dynamic";

// SHIELD: email connectors — the scheduled run (every minute): renew
// subscriptions and watches, reconcile mailboxes, read the fallback and work
// off the queue for every connected connector (sync.ts). Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const result = await runConnectorSync();
	return Response.json({ connectors: result.connectors, skipped: result.skipped });
}
