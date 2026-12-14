import { protectedResourceMetadata } from "@/lib/platform/agent-gateway/oauth-metadata";

export const dynamic = "force-dynamic";

// GET /.well-known/oauth-protected-resource[/api/mcp] — SHIELD: OAuth 2.0
// protected resource metadata (RFC 9728) for the MCP gateway, which the MCP
// authorization spec has clients read to find the authorization server.

export async function GET() {
	const metadata = protectedResourceMetadata();
	if (!metadata) return Response.json({ err: "Not found" }, { status: 404 });
	return Response.json(metadata, { headers: { "Cache-Control": "public, max-age=3600" } });
}
