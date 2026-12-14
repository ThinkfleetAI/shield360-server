import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseReviewInput, submitReview } from "@/lib/platform/agent-authorization/review";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent authorization — an access review.
//
// POST /api/agent-authorization/agents/:id/reviews { removeGrantIds?, notes? }
//   removes the grants named (this agent's only) and attests the rest. The
//   agent's owner may always review their own agent, so the route asks only
//   for read access; review.ts allows the owner or agent_authorization.review.
//   A change: refused while the deployment or the demo is read-only.

type Context = { params: { id: string } };

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (ctx.auditor) return Response.json({ err: m.AGENT_AUTHZ_REVIEW_NOT_ALLOWED }, { status: 403 });
	try {
		const review = await submitReview(ctx.tenantId, params.id, parseReviewInput(parsed.data), { userId: ctx.userId, canReview: ctx.canReview });
		await recordAuditEvent({
			action: "agent_authorization.review",
			category: "change",
			targetType: "agent_identity",
			targetId: params.id,
			metadata: { tenantId: ctx.tenantId, reviewOutcome: review.outcome, removedGrants: review.removedGrants, suggestions: review.findings.length, policyVersion: review.policyVersion },
		});
		return Response.json({ data: review }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const POST = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.read", POSTHandler, { requireDbConfig: true })));
