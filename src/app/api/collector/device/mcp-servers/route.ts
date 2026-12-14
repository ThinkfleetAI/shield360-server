import getMessage from "@/constants/messages";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { approvedMcpServers } from "@/lib/platform/collector/ide-mcp";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// GET /api/collector/device/mcp-servers
//
// SHIELD: the approved MCP servers of the device's own environment, for the
// VS Code extension to check workspace MCP configuration against (see
// lib/platform/collector/ide-mcp.ts). The collector token is the credential
// and decides the environment; nothing in the request can name another.
// A list that cannot be read is an error, never an empty list: the extension
// keeps the last list it had rather than flag every server.

async function GETHandler(request: Request) {
	const m = getMessage();
	const collector = await authenticateCollector(request.headers.get(COLLECTOR_TOKEN_HEADER));
	if (!collector) return Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	const [err, servers] = await asaw(approvedMcpServers(collector.databaseConfigId));
	if (err || !servers) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	return Response.json({ servers });
}

export const GET = GETHandler;
