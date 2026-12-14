import getMessage from "@/constants/messages";
import { resolveAgentPrincipal } from "@/lib/platform/agent-authorization/principal";
import { callContextFromHeaders } from "@/lib/platform/agent-authorization/enforce";
import { authorizePayment, parsePaymentRequest } from "@/lib/platform/agent-authorization/mandates/authorize";
import { MandateError } from "@/lib/platform/agent-authorization/mandates/store";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/agent-mandates/authorize — an agent asks before it pays.
// Authenticated by the agent's own token (Bearer), which decides the agent
// and its environment; nothing in the body can choose another.
//
//   { amountMinor, currency, counterparty, reference?, mandateId?, paymentId? }
//
// amountMinor is an integer in the currency's minor units (1999 for 19.99
// USD); counterparty is the merchant's host or a payee id. The person it pays
// for is the grantor of the mandate that allows it, never a header. Answers
// 200 with { outcome, reason, message, policyVersion, decisionId, paymentId,
// mandateId } and, when allowed, { proof, proofExpiresAt }: the signed proof
// of authority for the merchant (header Shield360-Mandate). needs_approval
// leaves the payment waiting for a person; once approved, ask again with its
// paymentId. Every answer is in the decision log.

const MAX_BODY_BYTES = 8 * 1024;
const PER_MINUTE = 120;

export async function POST(request: Request) {
	const m = getMessage();
	const agent = await resolveAgentPrincipal(request);
	if (!agent) return Response.json({ err: m.AGENT_AUTHZ_CHECK_TOKEN_REQUIRED, code: "agent_token_invalid" }, { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="shield360-agent"' } });
	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) return Response.json({ err: m.AGENT_MANDATE_PAY_INVALID }, { status: 413 });
	const limit = await getLimiter().consume(`agent-mandates:authorize:${agent.id}`, PER_MINUTE, 60_000);
	if (!limit.allowed) return Response.json({ err: m.AGENT_MANDATE_PAY_INVALID }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const [err, input] = parsePaymentRequest(body);
	if (err || !input) return Response.json({ err }, { status: 400 });
	try {
		const answer = await authorizePayment({ id: agent.id, name: agent.name, tenantId: agent.tenantId }, input, callContextFromHeaders(request.headers));
		return Response.json(
			{
				outcome: answer.outcome,
				reason: answer.reason,
				message: answer.message,
				policyVersion: answer.policyVersion,
				decisionId: answer.decisionId,
				paymentId: answer.paymentId,
				mandateId: answer.mandateId,
				...(answer.proof ? { proof: answer.proof, proofExpiresAt: answer.proofExpiresAt } : {}),
			},
			{ headers: { "Cache-Control": "no-store" } }
		);
	} catch (error) {
		if (error instanceof MandateError) return Response.json({ err: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
		throw error;
	}
}
