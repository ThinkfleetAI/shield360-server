import { handleGatewayMessage } from "./server";
import { gatewaySessionId } from "@/lib/platform/sequence-policies/gateway";
import { callContextFromHeaders } from "@/lib/platform/agent-authorization/enforce";
// SHIELD: Copilot integration — OAuth access tokens and API-key headers as well as agent tokens.
import { authenticateGatewayCaller, hasScope } from "./oauth";
import { profileOf } from "./copilot-schema";
import { protectedResourceMetadataUrl } from "./oauth-metadata";
// SHIELD: gateway workspaces.
import { workspaceForAgent } from "./workspaces";
import getMessage from "@/constants/messages";

// One POST to the Shield360 MCP gateway: /api/mcp, or a workspace's
// /api/mcp/w/<slug>. Both routes answer through here, so authentication,
// limits and the request context are the same on every endpoint.
//
// Agents connect with their own agent token as a Bearer credential (or in an
// X-API-Key header, for clients such as Copilot Studio whose "API key" option
// names the header), or with an OAuth access token issued to the agent by
// /api/mcp/oauth/token. Everything they can see and do comes from their
// grants; see server.ts. `?profile=copilot` lists tools with names and schemas
// Microsoft Copilot accepts.

const MAX_BODY_BYTES = 1_000_000;

function unauthorized() {
	const metadata = protectedResourceMetadataUrl();
	return Response.json(
		{ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized: send an agent token or an OAuth access token as a Bearer credential." } },
		{
			status: 401,
			headers: { "WWW-Authenticate": `Bearer realm="shield360-gateway"${metadata ? `, resource_metadata="${metadata}"` : ""}` },
		}
	);
}

export async function serveGatewayPost(request: Request, workspaceSlug?: string): Promise<Response> {
	const caller = await authenticateGatewayCaller(request.headers);
	if (!caller || !hasScope(caller, "mcp")) return unauthorized();

	// SHIELD: gateway workspaces — unknown, disabled and closed-to-this-agent look the same.
	let workspace;
	if (workspaceSlug !== undefined) {
		workspace = await workspaceForAgent(caller.tenantId, caller.id, workspaceSlug);
		if (!workspace) {
			return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: getMessage().GATEWAY_WORKSPACE_UNAVAILABLE } }, { status: 404 });
		}
	}

	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) {
		return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large." } }, { status: 413 });
	}
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
	}

	// SHIELD: the client's MCP session keys the sequence-policy window.
	// SHIELD: agent authorization — the person the agent acts for and its run context (X-Shield360-On-Behalf-Of, X-Shield360-Environment).
	// An OAuth caller proved who it acts for; that person wins over the header.
	const answer = await handleGatewayMessage(caller, body, {
		sessionId: gatewaySessionId(caller.id, request.headers.get("mcp-session-id")),
		profile: profileOf(request.url),
		context: { ...callContextFromHeaders(request.headers), verifiedUserId: caller.userId },
		workspace,
	});
	// Notifications and client responses are acknowledged without a body.
	if (answer === null) return new Response(null, { status: 202 });
	return Response.json(answer);
}

// No server-initiated stream: the gateway is stateless and answers each POST.
export function gatewayMethodNotAllowed(): Response {
	return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
