import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { pullPatchFeed } from "@/lib/security/patch-feed/pull";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// SHIELD: POST /api/security/patch-feed/refresh — the scheduled pull of the
// signed CVE protection feed from SHIELD360_PATCH_FEED_URL (self-hosted
// installs; lib/security/patch-feed/pull.ts). Cron-only: the middleware
// checks the header against CRON_JOB_ROUTES too, and this repeats it so the
// route is safe on its own. Answers what happened, never the feed itself.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const pulled = await pullPatchFeed().catch(() => ({ ran: true as const, error: "fetch_failed" as const }));
	if (!pulled.ran) return Response.json({ ran: false, reason: pulled.reason });
	if ("error" in pulled) return Response.json({ ran: true, error: pulled.error });
	const r = pulled.result;
	return Response.json(r.ok ? { ran: true, stored: r.stored, version: r.version } : { ran: true, error: r.error, ...("field" in r ? { field: r.field, reason: r.reason } : {}) });
}
