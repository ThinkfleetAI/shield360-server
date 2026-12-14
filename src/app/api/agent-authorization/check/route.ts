import getMessage from "@/constants/messages";
import { resolveAgentPrincipal } from "@/lib/platform/agent-authorization/principal";
import { enforcementPointBinding } from "@/lib/platform/agent-authorization/binding";
import { actionOfMethod } from "@/lib/platform/agent-authorization/actions";
import { authorize, callContextFromHeaders } from "@/lib/platform/agent-authorization/enforce";
import { countedCost, priceModelCall, readTokens } from "@/lib/platform/agent-authorization/pricing";
import { LIMITS, type AuthzTarget } from "@/lib/platform/agent-authorization/types";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/agent-authorization/check — the AI proxy's enforcement
// point (and any other point holding the agent's token: a customer-run proxy,
// an SDK wrapper). Authenticated by the agent's own token as a Bearer
// credential, which decides the agent and its environment: nothing in the
// body can choose another.
//
//   { kind: "model", model, provider?, inputTokens?, maxOutputTokens?, estimatedCostUsd? }
//       approved models, the environment's approved-model list, and the
//       agent's daily and monthly spend limits. Shield360 prices the call
//       itself from the model and token counts (the environment's model
//       prices) and counts the higher of that and the caller's estimate; a
//       call it cannot price that carries no positive estimate has an
//       unknown cost and is denied (cost_unknown) — never counted as free.
//
// This is a decision service, not a proxy: it is enforced where the caller
// asks it before every call and obeys the answer. Shield360's AI proxy (local,
// container and hosted) asks it for every model call that carries the agent's
// token in X-Shield360-Agent-Token (cli/internal/proxy/agentauthz.go); a
// customer-run proxy or SDK wrapper may too.
//
// An enforcement point that proves its environment binds the decision to it
// (binding.ts): the AI proxy's collector token, or the hosted proxy's service
// secret with the proxy key the request came in on. An agent of another
// environment is refused (403 agent_tenant_mismatch), and a point credential
// that is not valid is 401 enforcement_point_rejected, which the proxy treats
// as "cannot check", never as a verdict on the agent.
//   { kind: "destination", host, method? }
//       the external hosts the agent may reach, with the action its method needs
//
// The person the agent acts for and its run context come from the
// X-Shield360-On-Behalf-Of and X-Shield360-Environment headers, as at the MCP
// gateway. Answers { outcome, reason, message, policyVersion, decisionId }:
// 200 whatever the outcome, so a proxy reads one shape. Every answer is in the
// decision log.

const MAX_BODY_BYTES = 16 * 1024;
const PER_MINUTE = 600;
const HOST = /^[a-z0-9.-]{1,253}$/;

export async function POST(request: Request) {
	const m = getMessage();
	const agent = await resolveAgentPrincipal(request);
	if (!agent) return Response.json({ err: m.AGENT_AUTHZ_CHECK_TOKEN_REQUIRED, code: "agent_token_invalid" }, { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="shield360-agent"' } });
	const binding = await enforcementPointBinding(request);
	if (binding.kind === "rejected") return Response.json({ err: m.AGENT_AUTHZ_CHECK_POINT_REJECTED, code: "enforcement_point_rejected" }, { status: 401 });
	if (binding.kind === "bound" && binding.tenantId !== agent.tenantId) return Response.json({ err: m.AGENT_AUTHZ_CHECK_TENANT_MISMATCH, code: "agent_tenant_mismatch" }, { status: 403 });
	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) return Response.json({ err: m.AGENT_AUTHZ_CHECK_INVALID }, { status: 413 });
	const limit = await getLimiter().consume(`agent-authz:check:${agent.id}`, PER_MINUTE, 60_000);
	if (!limit.allowed) return Response.json({ err: m.AGENT_AUTHZ_CHECK_INVALID }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });

	let body: Record<string, unknown>;
	try {
		const parsed: unknown = await request.json();
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
		body = parsed as Record<string, unknown>;
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}

	let target: AuthzTarget;
	if (body.kind === "model") {
		const model = typeof body.model === "string" ? body.model.trim().slice(0, LIMITS.entry) : "";
		const estimate = body.estimatedCostUsd === undefined || body.estimatedCostUsd === null ? null : Number(body.estimatedCostUsd);
		const tokens = readTokens(body.inputTokens, body.maxOutputTokens ?? body.outputTokens);
		if (!model || tokens === "invalid" || (estimate !== null && (!Number.isFinite(estimate) || estimate < 0 || estimate > LIMITS.maxSpendUsd))) {
			return Response.json({ err: m.AGENT_AUTHZ_CHECK_INVALID }, { status: 400 });
		}
		const provider = typeof body.provider === "string" ? body.provider.trim().toLowerCase().slice(0, 64) || undefined : undefined;
		const serverPrice = tokens ? await priceModelCall(agent.tenantId, model, provider, tokens) : null;
		target = { kind: "model", model, provider, estimatedCostUsd: countedCost(serverPrice, estimate) };
	} else if (body.kind === "destination") {
		const host = typeof body.host === "string" ? body.host.trim().toLowerCase().replace(/\.$/, "") : "";
		if (!HOST.test(host)) return Response.json({ err: m.AGENT_AUTHZ_CHECK_INVALID }, { status: 400 });
		target = { kind: "destination", host, action: actionOfMethod(typeof body.method === "string" ? body.method : "GET") };
	} else {
		return Response.json({ err: m.AGENT_AUTHZ_CHECK_INVALID }, { status: 400 });
	}

	const decision = await authorize({ id: agent.id, name: agent.name, tenantId: agent.tenantId }, "ai_proxy", target, callContextFromHeaders(request.headers));
	return Response.json(
		{
			outcome: decision.outcome,
			reason: decision.reason,
			message: decision.message,
			policyVersion: decision.policyVersion,
			decisionId: decision.decisionId,
			// What the call was counted as against the spend limits, for a model call.
			...(target.kind === "model" ? { countedCostUsd: target.estimatedCostUsd } : {}),
		},
		{ headers: { "Cache-Control": "no-store" } }
	);
}
