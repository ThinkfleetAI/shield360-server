import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { deleteActionPolicy, parseActionPolicy, updateActionPolicy } from "@/lib/platform/agent-gateway/protect/policies";
import { parseJsonBody } from "@/utils/request-json";
import { adminContext, gatewayError } from "../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Shield Protect — one action policy.
// PUT    /api/agent-access/protect/policies/:id
// DELETE /api/agent-access/protect/policies/:id

type Context = { params: { id: string } };

async function PUTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, input] = parseActionPolicy(parsed.data);
	if (err || !input) return Response.json({ err }, { status: 400 });
	try {
		return Response.json({ data: await updateActionPolicy(ctx.tenantId, params.id, input) });
	} catch (error) {
		return gatewayError(error);
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	if (!(await deleteActionPolicy(ctx.tenantId, params.id))) return Response.json({ err: getMessage().PROTECT_POLICY_NOT_FOUND }, { status: 404 });
	return Response.json({ data: { id: params.id } });
}

export const PUT = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access.write", PUTHandler)));
export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access.write", DELETEHandler)));
