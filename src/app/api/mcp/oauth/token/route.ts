import { authenticateClient, exchangeToken, OAuthError } from "@/lib/platform/agent-gateway/oauth";
import { writeAuditEvent, organisationOfConfig } from "@/lib/audit/record";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { clientAddress } from "@/lib/ratelimit/client-ip";

export const dynamic = "force-dynamic";

// POST /api/mcp/oauth/token — SHIELD: the OAuth 2.0 token endpoint for the
// MCP gateway and the Shield360 Copilot agent API.
//
// Called by Microsoft (Copilot Studio connectors, the Teams Developer Portal
// OAuth vault) and by scripts, never with a session. The client authenticates
// with its agent id and agent token (HTTP Basic or client_secret_post);
// nothing in the body is acted on before that. Grants: authorization_code
// (with PKCE when the code was issued with a challenge), refresh_token and
// client_credentials. Every issue and refusal is audited without the secret.

const MAX_BODY_BYTES = 16 * 1024;
const PER_MINUTE = 30;

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

function oauthError(error: OAuthError) {
	const headers: Record<string, string> = { ...NO_STORE };
	if (error.status === 401) headers["WWW-Authenticate"] = 'Basic realm="shield360-oauth"';
	return Response.json({ error: error.code, error_description: error.message }, { status: error.status, headers });
}

async function audit(request: Request, outcome: "success" | "denied" | "failed", status: number, tenantId: string | undefined, agentId: string | undefined, grantType: string) {
	await writeAuditEvent(
		{
			category: "auth",
			action: "agent_oauth.token",
			outcome,
			status,
			method: "POST",
			path: "/api/mcp/oauth/token",
			targetType: "agent",
			targetId: agentId,
			metadata: { grantType: grantType.slice(0, 40) },
		},
		{ actorType: "system", actorId: agentId, databaseConfigId: tenantId, organisationId: tenantId ? await organisationOfConfig(tenantId).catch(() => undefined) : undefined },
		request
	);
}

export async function POST(request: Request) {
	const limit = await getLimiter().consume(`agent-oauth-token:${clientAddress(request.headers) || "unknown"}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json({ error: "slow_down", error_description: "Too many token requests." }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.ceil(limit.resetMs / 1000)) } });
	}

	const raw = await request.text();
	if (raw.length > MAX_BODY_BYTES) return oauthError(new OAuthError("invalid_request", "Request too large."));
	const type = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
	let form: URLSearchParams;
	if (type === "application/x-www-form-urlencoded") {
		form = new URLSearchParams(raw);
	} else if (type === "application/json") {
		try {
			const parsed = JSON.parse(raw);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
			form = new URLSearchParams(Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "string") as [string, string][]);
		} catch {
			return oauthError(new OAuthError("invalid_request", "Malformed JSON."));
		}
	} else {
		return oauthError(new OAuthError("invalid_request", "Send application/x-www-form-urlencoded."));
	}
	const grantType = form.get("grant_type") || "";

	let client;
	try {
		client = await authenticateClient(request.headers.get("authorization"), form);
	} catch (error) {
		if (!(error instanceof OAuthError)) throw error;
		await audit(request, "denied", error.status, undefined, undefined, grantType);
		return oauthError(error);
	}

	try {
		const tokens = await exchangeToken(client, form);
		await audit(request, "success", 200, client.tenantId, client.id, grantType);
		return Response.json(tokens, { headers: NO_STORE });
	} catch (error) {
		if (!(error instanceof OAuthError)) throw error;
		await audit(request, "failed", error.status, client.tenantId, client.id, grantType);
		return oauthError(error);
	}
}
