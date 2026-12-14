import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { decideElevation, parseElevationDecision } from "@/lib/platform/agent-authorization/elevation";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent authorization — deciding an elevation request.
//
// POST /api/agent-authorization/elevations/:id
//   { decision: "approve", hours?, riskRating? } | { decision: "reject", reason }
//   | { decision: "withdraw" }
//   Approving or rejecting needs agent_authorization.approve and is refused to
//   the requester, the agent's owner and the person it would act for
//   (elevation.ts). Withdrawing is the requester's alone. The route asks only
//   for read access so a requester can withdraw; every rule is applied by
//   decideElevation, which an approval channel (Teams) calls too.

type Context = { params: { id: string } };

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, input] = parseElevationDecision(parsed.data);
	if (err || !input) return Response.json({ err }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (ctx.auditor) return Response.json({ err: m.AGENT_AUTHZ_APPROVE_NOT_ALLOWED }, { status: 403 });
	try {
		const elevation = await decideElevation(ctx.tenantId, params.id, input, { userId: ctx.userId, canApprove: ctx.canApprove });
		await recordAuditEvent({
			action: `agent_authorization.elevation.${input.decision}`,
			category: "change",
			targetType: "agent_elevation_request",
			targetId: params.id,
			metadata: {
				tenantId: ctx.tenantId,
				agentId: elevation.agentId,
				dimension: elevation.dimension,
				action: elevation.action,
				grantExpiresAt: elevation.grantExpiresAt ?? "",
				grantId: elevation.grantId ?? "",
			},
		});
		return Response.json({ data: elevation }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const POST = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.read", POSTHandler, { requireDbConfig: true })));
