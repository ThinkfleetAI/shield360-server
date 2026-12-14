import { appBaseUrl } from "@/lib/alerts/channels/format";
import { OAUTH_SCOPES } from "./oauth";

// SHIELD: Copilot integration — OAuth discovery documents.
//
//   /.well-known/oauth-authorization-server   RFC 8414
//   /.well-known/oauth-protected-resource     RFC 9728, as the MCP
//                                             authorization spec asks
//
// Built from the deployment's configured public address, never the request's
// Host header. Dynamic client registration is not offered: an OAuth client is
// an agent an administrator created in Shield360.

export function authorizationServerMetadata(env: Record<string, string | undefined> = process.env) {
	const base = appBaseUrl(env);
	if (!base) return null;
	return {
		issuer: base,
		authorization_endpoint: `${base}/api/mcp/oauth/authorize`,
		token_endpoint: `${base}/api/mcp/oauth/token`,
		response_types_supported: ["code"],
		grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
		token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
		code_challenge_methods_supported: ["S256"],
		scopes_supported: [...OAUTH_SCOPES],
	};
}

export function protectedResourceMetadata(env: Record<string, string | undefined> = process.env) {
	const base = appBaseUrl(env);
	if (!base) return null;
	return {
		resource: `${base}/api/mcp`,
		authorization_servers: [base],
		bearer_methods_supported: ["header"],
		scopes_supported: [...OAUTH_SCOPES],
		resource_name: "Shield360 MCP gateway",
	};
}

export function protectedResourceMetadataUrl(env: Record<string, string | undefined> = process.env): string | null {
	const base = appBaseUrl(env);
	return base ? `${base}/.well-known/oauth-protected-resource/api/mcp` : null;
}
