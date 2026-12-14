import { gatewayMethodNotAllowed, serveGatewayPost } from "@/lib/platform/agent-gateway/serve";

export const dynamic = "force-dynamic";

// POST /api/mcp — the Shield360 MCP gateway (streamable HTTP, JSON answers).
// Authentication, limits and the request context live in
// lib/platform/agent-gateway/serve.ts, shared with workspace endpoints
// (/api/mcp/w/<slug>).

export async function POST(request: Request) {
	return serveGatewayPost(request);
}

export async function GET() {
	return gatewayMethodNotAllowed();
}

export async function DELETE() {
	return gatewayMethodNotAllowed();
}
