import { gatewayMethodNotAllowed, serveGatewayPost } from "@/lib/platform/agent-gateway/serve";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: gateway workspaces.
// POST /api/mcp/w/:workspace — a workspace's MCP endpoint: the gateway,
// narrowed to the tools the workspace picks, with its instructions and
// prompts. The same agent tokens and OAuth access tokens as /api/mcp.

type Context = { params: { workspace: string } };

async function POSTRoute(request: Request, { params }: Context) {
	return serveGatewayPost(request, String(params.workspace || ""));
}

export async function GET() {
	return gatewayMethodNotAllowed();
}

export async function DELETE() {
	return gatewayMethodNotAllowed();
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const POST = withResolvedParams(POSTRoute);
