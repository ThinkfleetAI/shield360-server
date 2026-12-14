import getMessage from "@/constants/messages";
import { resolveAgentPrincipal } from "@/lib/platform/agent-authorization/principal";
import { callContextFromHeaders } from "@/lib/platform/agent-authorization/enforce";
import { issuePassport, parsePassportRequest, PassportError } from "@/lib/platform/agent-authorization/passports/issue";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/agent-passports — an agent asks for a passport to show
// one receiver. Authenticated by the agent's own token (Bearer), which
// decides the agent and its environment; nothing in the body can choose
// another.
//
//   { audience: "api.example.com" | "https://api.example.com", scopes?: string[], onBehalfOf?: <user id> }
//
// Decided as a request to reach the receiver's host (the agent's kill switch,
// run context, the person it acts for and its destination list), logged
// under the "Agent passports" enforcement point. The run context comes from
// X-Shield360-Environment; onBehalfOf, else X-Shield360-On-Behalf-Of, names
// the person.
//
//   201 { passport, passportId, expiresAt, decisionId }   send it as the Shield360-Agent header
//   202 { code: "needs_approval", reason, elevationId? }  ask for the destination (request-access)
//   403 { code: <reason>, message, decisionId }
//
// 400 malformed JSON or input, 401 no agent token, 429 too many asks.

const MAX_BODY_BYTES = 8 * 1024;
const PER_MINUTE = 60;

export async function POST(request: Request) {
	const m = getMessage();
	const agent = await resolveAgentPrincipal(request);
	if (!agent) return Response.json({ err: m.AGENT_AUTHZ_CHECK_TOKEN_REQUIRED, code: "agent_token_invalid" }, { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="shield360-agent"' } });
	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
	const limit = await getLimiter().consume(`agent-passports:issue:${agent.id}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json({ err: m.AGENT_PASSPORT_RATE_LIMITED, code: "rate_limited" }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	}
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY_BYTES) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const [err, input] = parsePassportRequest(body);
	if (err || !input) return Response.json({ err }, { status: 400 });

	const headers = { "Cache-Control": "no-store" };
	try {
		const answer = await issuePassport({ id: agent.id, name: agent.name, tenantId: agent.tenantId }, input, callContextFromHeaders(request.headers));
		if (answer.outcome === "allow" && answer.passport) {
			return Response.json({ passport: answer.passport, passportId: answer.passportId, expiresAt: answer.expiresAt, decisionId: answer.decisionId }, { status: 201, headers });
		}
		if (answer.outcome === "needs_approval") {
			return Response.json(
				{ code: "needs_approval", reason: answer.reason, message: answer.message, decisionId: answer.decisionId, ...(answer.pendingElevationId ? { elevationId: answer.pendingElevationId } : {}) },
				{ status: 202, headers }
			);
		}
		return Response.json({ code: answer.reason, message: answer.message, decisionId: answer.decisionId }, { status: 403, headers });
	} catch (error) {
		if (error instanceof PassportError) return Response.json({ err: error.message, code: error.code }, { status: error.status, headers });
		throw error;
	}
}
