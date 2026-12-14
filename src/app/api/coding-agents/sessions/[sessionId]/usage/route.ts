import { withAccessLog } from "@/lib/audit/route";
/**
 * GET /api/coding-agents/sessions/[sessionId]/usage
 *
 * SHIELD: drill-down (F2) — one session's per-request usage lines for
 * Finance's session cost panel: when, which model, tokens and the cost each
 * call recorded, newest first, at most SESSION_USAGE_LIMIT. Never a prompt,
 * an answer or a tool argument. Gated like the digest (coding_agents.read,
 * the caller's own scope), and withheld wherever the digest is (the cohort
 * floor for non-admin viewers).
 */

import { CodingAgentUnauthorizedError } from "@/lib/platform/coding-agents/auth";
import { requireCodingAgentQueryContext } from "@/lib/platform/coding-agents/source";
import { getCodingSessionUsage } from "@/lib/platform/coding-agents/queries";
import { withRouteAccess } from "@/lib/access/route-access";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

const SESSION_ID = /^[A-Za-z0-9._:-]{1,200}$/;

async function GETHandler(request: Request, context: { params: { sessionId: string } }) {
	let sessionId = "";
	try {
		sessionId = decodeURIComponent(context.params.sessionId || "").trim();
	} catch {
		sessionId = "";
	}
	if (!SESSION_ID.test(sessionId)) return Response.json({ error: "Bad sessionId" }, { status: 400 });
	let auth;
	try {
		auth = await requireCodingAgentQueryContext(request);
	} catch (err) {
		if (err instanceof CodingAgentUnauthorizedError) return Response.json({ error: err.message }, { status: 401 });
		throw err;
	}
	try {
		const usage = await getCodingSessionUsage(auth, sessionId);
		if (!usage) return Response.json({ error: "Not found" }, { status: 404 });
		return Response.json({ data: usage }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		console.error("coding_agent.session.usage_failed", err instanceof Error ? err.name : "error");
		return Response.json({ error: "Internal error" }, { status: 500 });
	}
}

export const GET = withResolvedParams(
	withAccessLog("coding-agents.session.read", withRouteAccess("coding_agents.read", GETHandler), (_body, context) => ({ targetType: "coding-session", targetId: context?.params?.sessionId }))
);
