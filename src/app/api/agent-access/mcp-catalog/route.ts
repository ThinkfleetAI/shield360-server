import { withRouteAccess } from "@/lib/access/route-access";
import { MCP_SERVER_CATALOG, discoveredMcpServers } from "@/lib/platform/agent-gateway/server-catalog";
import { consoleLog } from "@/utils/log";
import { adminContext } from "../shared";

export const dynamic = "force-dynamic";

// SHIELD: MCP server catalog and discovery.
// GET /api/agent-access/mcp-catalog — well-known MCP servers to add, and the
// MCP servers the collector found on this environment's computers, each
// marked with the registered service that manages it. When discovery cannot
// be read, the catalog is still returned and `discoveredError` says so.

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	let discovered: Awaited<ReturnType<typeof discoveredMcpServers>> = [];
	let discoveredError = false;
	try {
		discovered = await discoveredMcpServers(ctx.tenantId);
	} catch (error) {
		consoleLog(`MCP discovery could not be read: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		discoveredError = true;
	}
	return Response.json({ data: { catalog: MCP_SERVER_CATALOG, discovered, discoveredError } }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = withRouteAccess("agent_access.read", GETHandler);
