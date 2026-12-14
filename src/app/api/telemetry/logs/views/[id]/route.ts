import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { deleteSavedView, updateSavedView } from "@/lib/platform/saved-views/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one saved view of the log explorer. Only the person who saved it
// renames, shares, re-saves (PATCH { name?, shared?, filters? }) or deletes it.

async function PATCHHandler(request: Request, { params }: { params: { id: string } }) {
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(request, (scope) => updateSavedView(scope, "logs", params.id, body));
}

async function DELETEHandler(request: Request, { params }: { params: { id: string } }) {
	return withSavedViewScope(request, (scope) => deleteSavedView(scope, "logs", params.id));
}

export const PATCH = withResolvedParams(withRouteAccess("logs.read", withDemoReadOnly(PATCHHandler)));
export const DELETE = withResolvedParams(withRouteAccess("logs.read", withDemoReadOnly(DELETEHandler)));
