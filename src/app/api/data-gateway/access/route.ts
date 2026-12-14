import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { listAccessPage, parseAccessQuery } from "@/lib/platform/data-gateway/access-log";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { DATA_ACCESS_RECORD_RETENTION_DAYS } from "@/lib/platform/retention/periods";

export const dynamic = "force-dynamic";

// SHIELD: agent data gateway — the access log.
//
// GET /api/data-gateway/access?agent=&table=&outcome=&from=&to=&page=&pageSize=
//
// One page of the current environment's access records, newest first, with
// the agents and tables the filters can choose from. Names and counts only,
// never a value. A malformed filter is a 400.

async function GETHandler(request: Request) {
	const query = parseAccessQuery(new URL(request.url).searchParams);
	if (!query) return Response.json({ err: getMessage().DATA_GATEWAY_ACCESS_FILTER_INVALID }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const page = await listAccessPage(ctx.tenantId, query);
	return Response.json({ data: { ...page, canExport: ctx.canExport, retentionDays: DATA_ACCESS_RECORD_RETENTION_DAYS } }, { headers: NO_STORE });
}

export const GET = withRouteAccess("data_gateway.read", GETHandler, { requireDbConfig: true });
