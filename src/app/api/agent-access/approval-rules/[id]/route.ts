import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { deleteApprovalRule, parseApprovalRule, updateApprovalRule } from "@/lib/platform/agent-gateway/approvals/rules";
import { parseJsonBody } from "@/utils/request-json";
import { adminContext, gatewayError } from "../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Copilot integration.
// PUT    /api/agent-access/approval-rules/:id — replace a rule (same body as POST).
// DELETE /api/agent-access/approval-rules/:id — remove it. Waiting approvals keep their state.

type Context = { params: { id: string } };

async function PUTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, input] = parseApprovalRule(parsed.data);
	if (err || !input) return Response.json({ err }, { status: 400 });
	try {
		return Response.json({ data: await updateApprovalRule(ctx.tenantId, params.id, input) });
	} catch (error) {
		return gatewayError(error);
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return (await deleteApprovalRule(ctx.tenantId, params.id))
		? Response.json({ data: { id: params.id } })
		: Response.json({ err: getMessage().GATEWAY_APPROVAL_RULE_NOT_FOUND }, { status: 404 });
}

export const PUT = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access.write", PUTHandler)));
export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access.delete", DELETEHandler)));
