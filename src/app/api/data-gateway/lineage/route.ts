import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { getLineage } from "@/lib/platform/data-lineage/sources";
import { parseLineageFilters, parseLineageWindow } from "@/lib/platform/data-lineage/types";

export const dynamic = "force-dynamic";

// SHIELD: data lineage.
//
// GET /api/data-gateway/lineage?period=30d|from=&to=&source=&consumer=&destination=&classification=&origin=
//
// Where the current environment's data came from, who used it and where it
// went, rebuilt from records Shield360 already keeps (lib/platform/data-lineage).
// Identifiers, classifications and counts — never a value. The environment
// is the caller's own, resolved from their session or key, never a parameter.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const window = parseLineageWindow(params);
	if (!window.ok) return Response.json({ err: getMessage().DATA_LINEAGE_INVALID_WINDOW }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const data = await getLineage(ctx.tenantId, window.window, parseLineageFilters(params));
	return Response.json({ data }, { headers: NO_STORE });
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
