import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { createSavedView, listSavedViews } from "@/lib/platform/saved-views/store";

export const dynamic = "force-dynamic";

// SHIELD: saved views of the log explorer, in the caller's environment.
//
// GET  /api/telemetry/logs/views — the caller's views and the shared ones.
// POST /api/telemetry/logs/views — save one: { name, filters, shared? }.

async function GETHandler(request: Request) {
	return withSavedViewScope(request, (scope) => listSavedViews(scope, "logs"));
}

async function POSTHandler(request: Request) {
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(request, (scope) => createSavedView(scope, "logs", body), 201);
}

export const GET = withRouteAccess("logs.read", GETHandler);
export const POST = withRouteAccess("logs.read", withDemoReadOnly(POSTHandler));
