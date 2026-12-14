import getMessage from "@/constants/messages";
// A session request carries no config of its own: resolve the caller's current one (failing closed).
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { withRouteAccess } from "@/lib/access/route-access";
import { FEEDBACK_DEFAULT_DAYS, FEEDBACK_MAX_DAYS, feedbackSummary, feedbackWindow, rootSpans } from "@/lib/platform/feedback/read";
import { intParam, nameParam } from "@/lib/platform/releases/route-params";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: user feedback — the Feedback tab.
//
// GET /api/telemetry/feedback[?days=1..90][&app=<name>]
//
// Scores only (no comments): totals, score by day, the worst-rated traces,
// score by release and by feature-flag variant. Comments are read per trace
// (./trace/[traceId]) with the permission to read request contents.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [authErr, tenantId] = await resolveCollectorTenant(request);
	if (authErr || !tenantId) return Response.json({ err: authErr || m.UNAUTHORIZED_USER }, { status: 401 });
	const q = new URL(request.url).searchParams;
	const app = nameParam(q.get("app"));
	const days = intParam(q.get("days"), 1, FEEDBACK_MAX_DAYS, FEEDBACK_DEFAULT_DAYS);
	if (app === null) return Response.json({ err: m.RELEASES_INVALID_APP }, { status: 400 });
	if (days === null) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	try {
		const summary = await feedbackSummary(tenantId, { days, app });
		const missing = summary.worst.filter((w) => !w.spanId).map((w) => w.traceId);
		if (missing.length) {
			const roots = await rootSpans(tenantId, missing, feedbackWindow(days).start);
			summary.worst = summary.worst.map((w) => (w.spanId ? w : { ...w, spanId: roots.get(w.traceId) || "" }));
		}
		return Response.json(summary);
	} catch (err) {
		consoleLog(`Feedback could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.FEEDBACK_READ_UNAVAILABLE }, { status: 503 });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
