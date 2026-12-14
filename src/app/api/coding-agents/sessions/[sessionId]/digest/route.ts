import { withAccessLog } from "@/lib/audit/route";
/**
 * GET /api/coding-agents/sessions/[sessionId]/digest
 *
 * Tiny rollup endpoint consumed by the trace-detail header pills
 * (Lines added / Lines deleted / Commits / Acceptance / PRs) so the
 * pills stay populated regardless of which span inside the session
 * the operator clicked into. The session-rollup attributes only
 * live on the session-root span at SessionEnd; this endpoint runs a
 * single grouped query against `otel_traces` to fold them up by
 * `chat_id` (= parent ?? session_id) so the same totals appear for
 * every span in the same chat thread.
 *
 * Kept narrow on purpose — the full session join (turns, tool
 * calls, MCP, edit decisions) is overkill when the pill row only
 * needs the seven counters. Gated through `requireCodingAgentAuth`,
 * and `getCodingSessionDigest` enforces the same COHORT_K_FLOOR
 * floor as the per-user page for non-admin viewers — a known
 * session_id should not become a side channel for low-volume
 * users' aggregate metrics.
 */

import { CodingAgentUnauthorizedError } from "@/lib/platform/coding-agents/auth";
import { requireCodingAgentQueryContext } from "@/lib/platform/coding-agents/source";
import { getCodingSessionDigest } from "@/lib/platform/coding-agents/queries";
import { sessionCoverage } from "@/lib/platform/coding-agents/coverage";
import { withRouteAccess } from "@/lib/access/route-access";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

async function GETHandler(
	request: Request,
	context: { params: { sessionId: string } },
) {
	let auth;
	try {
		auth = await requireCodingAgentQueryContext(request);
	} catch (err) {
		if (err instanceof CodingAgentUnauthorizedError) {
			return Response.json({ error: err.message }, { status: 401 });
		}
		throw err;
	}

	const sessionId = decodeURIComponent(context.params.sessionId || "").trim();
	if (!sessionId) {
		return Response.json({ error: "Missing sessionId" }, { status: 400 });
	}

	try {
		const digest = await getCodingSessionDigest(auth, sessionId);
		if (!digest) {
			return Response.json({ error: "Not found" }, { status: 404 });
		}
		// What the cost figure means and who paid it, from the same seats
		// and price book the Costs page uses. Best-effort: the digest is
		// the pills, and a coverage lookup failing must not empty them.
		let coverage = null;
		if (auth.dbConfigId) {
			try {
				coverage = await sessionCoverage(auth.dbConfigId, digest);
			} catch (err) {
				console.error("coding_agent.session.coverage_failed", err);
			}
		}
		return Response.json({ data: digest, coverage });
	} catch (err) {
		console.error("coding_agent.session.digest_failed", err);
		return Response.json({ error: "Internal error" }, { status: 500 });
	}
}

export const GET = withResolvedParams(withAccessLog(
	"coding-agents.session.read",
	withRouteAccess("coding_agents.read", GETHandler),
	(_body, context) => ({ targetType: "coding-session", targetId: context?.params?.sessionId })
));
