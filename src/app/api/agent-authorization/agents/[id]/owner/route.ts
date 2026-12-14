import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseOwnerInput, reassignOwner } from "@/lib/platform/agent-authorization/ownership";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent identity coverage — reassigning an enrolled agent's owner.
//
// POST /api/agent-authorization/agents/:id/owner { ownerUserId }
//   hands the agent to another active member of its organisation (not an
//   Auditor, not deactivated by the identity provider). Its grants and policy
//   are unchanged. The usual way to resolve an orphaned agent, whose owner
//   left the organisation. Audited with both owners' ids.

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
	try {
		const { ownerUserId } = parseOwnerInput(parsed.data);
		const result = await reassignOwner(ctx.tenantId, params.id, ownerUserId, ctx.userId);
		await recordAuditEvent({
			action: "agent_authorization.owner.reassign",
			category: "change",
			targetType: "agent_identity",
			targetId: params.id,
			metadata: { tenantId: ctx.tenantId, ownerUserId, previousOwnerUserId: result.previousOwnerUserId, wasOrphaned: result.wasOrphaned },
		});
		return Response.json({ data: { id: params.id, ownerUserId } }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const POST = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", POSTHandler, { requireDbConfig: true })));
