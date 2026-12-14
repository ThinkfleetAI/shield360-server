import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { createLogMetric, listLogMetrics } from "@/lib/platform/logs/metrics/store";

export const dynamic = "force-dynamic";

// SHIELD: log-based metrics of the caller's environment.
//
// GET  /api/telemetry/logs/metrics — every metric, with how far it is computed.
// POST /api/telemetry/logs/metrics — define one: { key, name, aggregation, attribute?, conditions, groupBy, intervalSec }.

async function GETHandler(request: Request) {
	return withSavedViewScope(request, (scope) => listLogMetrics(scope), 200, getMessage().LOG_METRIC_FAILED);
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(request, (scope) => createLogMetric(scope, body), 201, m.LOG_METRIC_FAILED);
}

export const GET = withRouteAccess("logs.read", GETHandler);
export const POST = withRouteAccess("alerts.manage", withDemoReadOnly(withAudit(POSTHandler)));
