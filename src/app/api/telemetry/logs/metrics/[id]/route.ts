import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { deleteLogMetric, updateLogMetric } from "@/lib/platform/logs/metrics/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one log-based metric of the caller's environment.
//
// PATCH  /api/telemetry/logs/metrics/{id} — change it (the key stays); a change to what is computed starts its series again.
// DELETE /api/telemetry/logs/metrics/{id} — remove it; its points age out.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function PATCHHandler(request: Request, context: { params: { id: string } }) {
	const m = getMessage();
	if (!ID.test(context.params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(request, (scope) => updateLogMetric(scope, context.params.id, body), 200, m.LOG_METRIC_FAILED);
}

async function DELETEHandler(request: Request, context: { params: { id: string } }) {
	const m = getMessage();
	if (!ID.test(context.params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(request, (scope) => deleteLogMetric(scope, context.params.id), 200, m.LOG_METRIC_FAILED);
}

export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", withDemoReadOnly(withAudit(PATCHHandler))));
export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withDemoReadOnly(withAudit(DELETEHandler))));
