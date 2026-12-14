import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { decidePayment } from "@/lib/platform/agent-authorization/mandates/store";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent mandates — POST /api/agent-authorization/mandates/payments/:id
// { decision: "approve" | "reject" } — a person's answer to a payment waiting
// for approval: the mandate's grantor, or an approver. An approved payment is
// made when the agent asks again naming it, within a day.

type Context = { params: { id: string } };

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody<{ decision?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const decision = parsed.data?.decision;
	if (decision !== "approve" && decision !== "reject") return Response.json({ err: m.AGENT_MANDATE_DECISION_REQUIRED }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (ctx.auditor) return Response.json({ err: m.AGENT_MANDATE_DECIDE_NOT_ALLOWED }, { status: 403, headers: NO_STORE });
	try {
		const result = await decidePayment(ctx.tenantId, params.id, ctx.userId, decision === "approve", ctx.canApprove);
		await recordAuditEvent({
			action: decision === "approve" ? "agent_authorization.mandate.payment.approve" : "agent_authorization.mandate.payment.reject",
			category: "change",
			targetType: "agent_identity",
			targetId: result.agentId,
			metadata: { tenantId: ctx.tenantId, mandateId: result.mandateId, paymentId: result.id, amountMinor: result.amountMinor, currency: result.currency },
		});
		return Response.json({ data: result }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const POST = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.read", POSTHandler, { requireDbConfig: true })));
