import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { createActionPolicy, listActionPolicies, parseActionPolicy } from "@/lib/platform/agent-gateway/protect/policies";
import { parseJsonBody } from "@/utils/request-json";
import { adminContext, gatewayError } from "../../shared";

export const dynamic = "force-dynamic";

// SHIELD: Shield Protect — action policies.
// GET  /api/agent-access/protect/policies
// POST /api/agent-access/protect/policies  { name, toolPatterns, agentIds?, effect, conditions?, limits?, approvalChannelIds?, approvalExpiresMinutes?, priority?, enabled? }

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await listActionPolicies(ctx.tenantId) });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, input] = parseActionPolicy(parsed.data);
	if (err || !input) return Response.json({ err }, { status: 400 });
	try {
		return Response.json({ data: await createActionPolicy(ctx.tenantId, ctx.userId, input) }, { status: 201 });
	} catch (error) {
		return gatewayError(error);
	}
}

export const GET = withCurrentOrganisationPermission("agent_access.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("agent_access.write", POSTHandler));
