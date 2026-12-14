import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { applyBaseline } from "@/lib/platform/agent-gateway/protect/baseline";
import { parseJsonBody } from "@/utils/request-json";
import { adminContext, gatewayError } from "../../shared";

export const dynamic = "force-dynamic";

// SHIELD: Shield Protect — apply the high-risk actions baseline to the caller's environment.
// POST /api/agent-access/protect/baseline  {}
// Adds the baseline policies the environment does not hold; never changes one it does.
// The same permission as editing action policies.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	if (!parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	try {
		const applied = await applyBaseline(ctx.tenantId, ctx.userId);
		return Response.json({ data: applied }, { status: applied.created.length ? 201 : 200 });
	} catch (error) {
		return gatewayError(error);
	}
}

export const POST = withAudit(withCurrentOrganisationPermission("agent_access.write", POSTHandler));
