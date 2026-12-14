import getMessage from "@/constants/messages";
import { resolveAgentPrincipal } from "@/lib/platform/agent-authorization/principal";
import { callContextFromHeaders } from "@/lib/platform/agent-authorization/enforce";
import { requestAccessFromGateway } from "@/lib/platform/agent-authorization/gateway";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/agent-authorization/request-access — an agent outside the
// MCP gateway (behind the AI proxy) asks for a scope it lacks, as the
// gateway's request_access tool does: { kind?, name, action?, justification,
// hours? }. Authenticated by the agent's own token. The request waits for a
// person to approve it (elevation.ts); nothing is granted here.

const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request) {
	const m = getMessage();
	const agent = await resolveAgentPrincipal(request);
	if (!agent) return Response.json({ err: m.AGENT_AUTHZ_CHECK_TOKEN_REQUIRED }, { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="shield360-agent"' } });
	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
	const limit = await getLimiter().consume(`agent-authz:request:${agent.id}`, 30, 60_000);
	if (!limit.allowed) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	let body: Record<string, unknown>;
	try {
		const parsed: unknown = await request.json();
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
		body = parsed as Record<string, unknown>;
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const answer = await requestAccessFromGateway({ id: agent.id, name: agent.name, tenantId: agent.tenantId }, body, callContextFromHeaders(request.headers));
	const text = (answer.content[0] as { text?: string } | undefined)?.text ?? "";
	if (answer.isError) return Response.json({ err: text }, { status: 400 });
	return Response.json({ data: JSON.parse(text) }, { status: 202 });
}
