import getMessage from "@/constants/messages";
import { DelegationError, mintDelegation } from "@/lib/platform/agent-authorization/delegation-chain";
import { callContextFromHeaders, delegatorOf } from "@/lib/platform/agent-authorization/enforce";
import { resolveAgentPrincipal } from "@/lib/platform/agent-authorization/principal";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/agent-authorization/delegations — an agent hands work on.
// Authenticated by the calling agent's own token (Bearer), which decides the
// agent and its environment. Body:
//   { to: "<agent id or name>", actions?: ["read", ...], ttlSeconds?: 30-3600, parent?: "<token it holds>" }
// With parent, the new token extends that chain and can only narrow it.
// Without one, the person comes from the call context (X-Shield360-On-Behalf-Of,
// marked unverified). Answers { token, expiresAt, chain, actions }: the next
// agent sends the token in X-Shield360-Delegation to every enforcement point.

const MAX_BODY_BYTES = 16 * 1024;
const PER_MINUTE = 120;
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
	const m = getMessage();
	const agent = await resolveAgentPrincipal(request);
	if (!agent) return Response.json({ err: m.AGENT_AUTHZ_CHECK_TOKEN_REQUIRED, code: "agent_token_invalid" }, { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="shield360-agent"' } });
	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
	const limit = await getLimiter().consume(`agent-authz:delegate:${agent.id}`, PER_MINUTE, 60_000);
	if (!limit.allowed) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	let body: Record<string, unknown>;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY_BYTES) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		const parsed = JSON.parse(text) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
		body = parsed as Record<string, unknown>;
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const caller = { id: agent.id, name: agent.name, tenantId: agent.tenantId };
	try {
		const context = callContextFromHeaders(request.headers);
		const root = body.parent === undefined || body.parent === null ? await delegatorOf(agent.tenantId, { ...context, delegation: null }, agent.id) : null;
		const { token, claims } = await mintDelegation(caller, body, root);
		return Response.json({ token, expiresAt: new Date(claims.exp * 1000).toISOString(), chain: claims.chain.map((h) => h.name), actions: claims.actions, verified: claims.verified }, { status: 201, headers: NO_STORE });
	} catch (error) {
		if (error instanceof DelegationError) return Response.json({ err: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
		throw error;
	}
}
