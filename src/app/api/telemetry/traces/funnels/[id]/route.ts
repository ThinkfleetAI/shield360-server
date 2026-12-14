import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { deleteFunnel, getFunnel, updateFunnel } from "@/lib/platform/traces/funnel-store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one saved trace funnel. Only the person who saved it changes or deletes it.
// GET    /api/telemetry/traces/funnels/[id]
// PATCH  /api/telemetry/traces/funnels/[id] — { name?, definition?, shared? }
// DELETE /api/telemetry/traces/funnels/[id]

type Context = { params: Promise<{ id: string }> | { id: string } };

async function GETHandler(request: Request, context: Context) {
	const { id } = await context.params;
	return withSavedViewScope(request, (scope) => getFunnel(scope, id));
}

async function PATCHHandler(request: Request, context: Context) {
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const { id } = await context.params;
	return withSavedViewScope(request, (scope) => updateFunnel(scope, id, body));
}

async function DELETEHandler(request: Request, context: Context) {
	const { id } = await context.params;
	return withSavedViewScope(request, (scope) => deleteFunnel(scope, id));
}

export const GET = withResolvedParams(withRouteAccess("traces.read", GETHandler));
export const PATCH = withResolvedParams(withRouteAccess("traces.read", withDemoReadOnly(PATCHHandler)));
export const DELETE = withResolvedParams(withRouteAccess("traces.read", withDemoReadOnly(DELETEHandler)));
