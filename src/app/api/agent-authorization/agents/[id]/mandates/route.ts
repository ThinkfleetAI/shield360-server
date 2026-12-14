import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { createMandate, listMandates, parseMandateInput } from "@/lib/platform/agent-authorization/mandates/store";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent mandates — one agent's.
//
// GET  /api/agent-authorization/agents/:id/mandates
//      its mandates and its latest payments under them
// POST /api/agent-authorization/agents/:id/mandates
//      { purpose, currency, perPaymentMinor, totalMinor, approvalAboveMinor?,
//        counterparties, expiresInDays? } — the signed-in person lets the
//      agent pay for them within these terms. Their role must let agents act
//      for them (agent_delegation.write); the agent must be enrolled.

type Context = { params: { id: string } };

async function GETHandler(request: Request, { params }: Context) {
	const m = getMessage();
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	const data = await listMandates(ctx.tenantId, params.id);
	if (!data) return Response.json({ err: m.AGENT_AUTHZ_AGENT_NOT_FOUND }, { status: 404 });
	return Response.json({ data: { ...data, userId: ctx.userId, canManage: ctx.canManage, canApprove: ctx.canApprove, auditor: ctx.auditor } }, { headers: NO_STORE });
}

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (ctx.auditor) return Response.json({ err: m.AGENT_MANDATE_GRANTOR_NOT_PERMITTED }, { status: 403, headers: NO_STORE });
	try {
		const input = parseMandateInput(parsed.data);
		const created = await createMandate(ctx.tenantId, params.id, ctx.userId, input);
		// The terms, never the purpose text.
		await recordAuditEvent({
			action: "agent_authorization.mandate.create",
			category: "change",
			targetType: "agent_identity",
			targetId: params.id,
			metadata: {
				tenantId: ctx.tenantId,
				mandateId: created.id,
				currency: input.currency,
				perPaymentMinor: input.perPaymentMinor,
				totalMinor: input.totalMinor,
				approvalAboveMinor: input.approvalAboveMinor,
				counterparties: input.counterparties.length,
				expiresAt: input.expiresAt.toISOString(),
			},
		});
		return Response.json({ data: created }, { status: 201, headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const GET = withResolvedParams(withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true }));
export const POST = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.read", POSTHandler, { requireDbConfig: true })));
