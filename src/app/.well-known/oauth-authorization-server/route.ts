import { authorizationServerMetadata } from "@/lib/platform/agent-gateway/oauth-metadata";

export const dynamic = "force-dynamic";

// GET /.well-known/oauth-authorization-server — SHIELD: OAuth 2.0
// authorization server metadata (RFC 8414) for the MCP gateway. Public: it
// names endpoints, never a secret.

export async function GET() {
	const metadata = authorizationServerMetadata();
	if (!metadata) return Response.json({ err: "Not found" }, { status: 404 });
	return Response.json(metadata, { headers: { "Cache-Control": "public, max-age=3600" } });
}
