import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { listInboundPage, parseInboundQuery } from "@/lib/platform/inbound-agents/log";
import { NO_STORE, inboundRouteContext } from "@/lib/platform/inbound-agents/route-context";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: inbound agents — the inbound decision log.
//
// GET /api/inbound-agents/log?status=&decision=&assurance=&operator=&agent=&from=&to=&page=&pageSize=
//
// The current environment's checks, newest first, with the operators and
// agents the filters can choose from. Malformed filters are a 400.

async function GETHandler(request: Request) {
	const query = parseInboundQuery(new URL(request.url).searchParams);
	if (!query) return Response.json({ err: getMessage().INBOUND_AGENTS_FILTER_INVALID }, { status: 400, headers: NO_STORE });
	const ctx = await inboundRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const page = await listInboundPage(ctx.tenantId, query);
		return Response.json({ data: { ...page, canExport: ctx.canExport } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Inbound decision log could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().INBOUND_AGENTS_LOG_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true });
