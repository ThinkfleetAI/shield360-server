import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { revokeMandate } from "@/lib/platform/agent-authorization/mandates/store";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent mandates — DELETE /api/agent-authorization/mandates/:id ends
// a mandate now: its grantor, or anyone who manages agent authorization.
// Payments waiting under it lapse; proofs already issued stop verifying.

type Context = { params: { id: string } };

async function DELETEHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (ctx.auditor) return Response.json({ err: m.AGENT_MANDATE_REVOKE_NOT_ALLOWED }, { status: 403, headers: NO_STORE });
	try {
		const result = await revokeMandate(ctx.tenantId, params.id, ctx.userId, ctx.canManage);
		if (result.revoked) {
			await recordAuditEvent({
				action: "agent_authorization.mandate.revoke",
				category: "change",
				targetType: "agent_identity",
				targetId: result.agentId,
				metadata: { tenantId: ctx.tenantId, mandateId: result.id },
			});
		}
		return Response.json({ data: result }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const DELETE = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.read", DELETEHandler, { requireDbConfig: true })));
