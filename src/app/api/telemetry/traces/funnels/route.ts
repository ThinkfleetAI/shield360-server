import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { createFunnel, listFunnels } from "@/lib/platform/traces/funnel-store";

export const dynamic = "force-dynamic";

// SHIELD: trace funnels saved in the caller's environment.
// GET  /api/telemetry/traces/funnels — the caller's funnels and the shared ones.
// POST /api/telemetry/traces/funnels — save one: { name, definition: { steps }, shared? }.

async function GETHandler(request: Request) {
	return withSavedViewScope(request, (scope) => listFunnels(scope));
}

async function POSTHandler(request: Request) {
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(request, (scope) => createFunnel(scope, body), 201);
}

export const GET = withRouteAccess("traces.read", GETHandler);
export const POST = withRouteAccess("traces.read", withDemoReadOnly(POSTHandler));
