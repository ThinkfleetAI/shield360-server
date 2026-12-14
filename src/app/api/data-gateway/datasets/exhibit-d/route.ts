import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { readExhibitD } from "@/lib/platform/datasets/naic-store";
import { lineParam } from "@/lib/platform/datasets/naic";
import getMessage from "@/constants/messages";

export const dynamic = "force-dynamic";

// SHIELD: NAIC Exhibit D — the grid for one line of business.
//
// GET /api/data-gateway/datasets/exhibit-d?line=<line of business>
//
// The 25 data element rows filled from the data elements recorded on the
// environment's datasets that are not retired, the AI systems relying on the
// data, and the lines of business on record. Without `line`, every line.

async function GETHandler(request: Request) {
	const line = lineParam(new URL(request.url).searchParams);
	if (line === undefined) return Response.json({ err: getMessage().NAIC_DATA_LINE_INVALID }, { status: 400, headers: NO_STORE });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const grid = await readExhibitD(ctx.tenantId, line);
	return Response.json({ data: { ...grid, canExport: ctx.canExport } }, { headers: NO_STORE });
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
