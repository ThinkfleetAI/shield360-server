import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { readSuggestions } from "@/lib/platform/datasets/discovery";
import { parseLineageWindow } from "@/lib/platform/data-lineage/types";

export const dynamic = "force-dynamic";

// SHIELD: dataset registry — discovery assist.
//
// GET /api/data-gateway/datasets/suggestions?period=30d
//
// Data sources the current environment's lineage saw feeding agents and apps
// that look like datasets and that no registered dataset corresponds to.
// Names and counts only; nothing is registered.

async function GETHandler(request: Request) {
	const window = parseLineageWindow(new URL(request.url).searchParams);
	if (!window.ok) return Response.json({ err: getMessage().DATA_LINEAGE_INVALID_WINDOW }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await readSuggestions(ctx.tenantId, window.window) }, { headers: NO_STORE });
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
