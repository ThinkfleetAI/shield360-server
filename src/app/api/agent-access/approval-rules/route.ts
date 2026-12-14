import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { createApprovalRule, listApprovalRules, parseApprovalRule } from "@/lib/platform/agent-gateway/approvals/rules";
import { parseJsonBody } from "@/utils/request-json";
import { adminContext, gatewayError } from "../shared";

export const dynamic = "force-dynamic";

// SHIELD: Copilot integration — approval rules for gateway tool calls.
// GET  /api/agent-access/approval-rules — this environment's rules.
// POST /api/agent-access/approval-rules — { name, toolPatterns, agentIds?, channelIds?, expiresMinutes?, enabled? }

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await listApprovalRules(ctx.tenantId) });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, input] = parseApprovalRule(parsed.data);
	if (err || !input) return Response.json({ err }, { status: 400 });
	try {
		return Response.json({ data: await createApprovalRule(ctx.tenantId, ctx.userId, input) }, { status: 201 });
	} catch (error) {
		return gatewayError(error);
	}
}

export const GET = withCurrentOrganisationPermission("agent_access.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("agent_access.write", POSTHandler));
