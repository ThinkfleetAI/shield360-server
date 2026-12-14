import getMessage from "@/constants/messages";
import { organisationOfConfig, writeAuditEvent, type AuditCategory } from "@/lib/audit/record";
import { authenticateGatewayCaller, hasScope, type GatewayCaller } from "@/lib/platform/agent-gateway/oauth";
import { getLimiter } from "@/lib/ratelimit/limiter";

// SHIELD: Copilot integration — the plumbing every /api/copilot/v1 route
// shares.
//
//   who      an agent token (Bearer or X-API-Key) or an OAuth access token
//            issued to an agent — never a session cookie. The environment is
//            the agent's own; nothing in the request can name another.
//   scope    an OAuth token must carry the "copilot" scope.
//   limit    per agent, per minute.
//   audit    every call: the action, the agent, the person when the token
//            names one, the outcome and safe metadata (codes and counts).

const CALLS_PER_MINUTE = 60;

export type CopilotContext = { caller: GatewayCaller; request: Request };

export type CopilotResult = { status: number; body: unknown; audit?: Record<string, unknown>; targetId?: string };

export function copilotRoute(action: string, category: AuditCategory, handler: (ctx: CopilotContext) => Promise<CopilotResult>) {
	return async (request: Request): Promise<Response> => {
		const m = getMessage();
		const caller = await authenticateGatewayCaller(request.headers);
		if (!caller || !hasScope(caller, "copilot")) {
			return Response.json({ err: m.COPILOT_UNAUTHORIZED }, { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="shield360-copilot"' } });
		}
		const limit = await getLimiter().consume(`copilot:${caller.id}`, CALLS_PER_MINUTE, 60_000);
		if (!limit.allowed) {
			return Response.json({ err: m.COPILOT_RATE_LIMITED }, { status: 429, headers: { "Retry-After": String(Math.ceil(limit.resetMs / 1000)) } });
		}
		let result: CopilotResult;
		try {
			result = await handler({ caller, request });
		} catch (err) {
			await record(request, caller, action, category, 500, {});
			throw err;
		}
		await record(request, caller, action, category, result.status, result.audit || {}, result.targetId);
		return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
	};
}

async function record(request: Request, caller: GatewayCaller, action: string, category: AuditCategory, status: number, metadata: Record<string, unknown>, targetId?: string) {
	const organisationId = await organisationOfConfig(caller.tenantId).catch(() => undefined);
	const url = new URL(request.url);
	await writeAuditEvent(
		{
			category,
			action,
			outcome: status === 401 || status === 403 ? "denied" : status < 400 ? "success" : "failed",
			method: request.method,
			path: url.pathname,
			status,
			targetType: "copilot",
			targetId,
			metadata: { ...metadata, agentId: caller.id, via: caller.via },
		},
		caller.userId
			? { actorType: "user", actorId: caller.userId, organisationId, databaseConfigId: caller.tenantId }
			: { actorType: "system", actorId: caller.id, actorEmail: `Agent "${caller.name}"`, organisationId, databaseConfigId: caller.tenantId },
		request
	);
}

/** A JSON body, or null when it is not a JSON object (the route answers 400). */
export async function jsonObject(request: Request, maxBytes: number): Promise<Record<string, unknown> | null> {
	const raw = await request.text();
	if (raw.length > maxBytes) return null;
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}
