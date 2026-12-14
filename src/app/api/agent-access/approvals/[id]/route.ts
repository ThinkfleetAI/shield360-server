import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { decideApproval, isDecision } from "@/lib/platform/agent-gateway/approvals/requests";
import { refusalText } from "@/lib/platform/agent-gateway/approvals/chat";
import { parseJsonBody } from "@/utils/request-json";
import { adminContext } from "../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Copilot integration.
// POST /api/agent-access/approvals/:id  { decision: "approve" | "reject", reason? }
// Decides a waiting gateway tool call in this environment. The person the
// agent acted for (or, for a call with no person, the agent's creator)
// cannot decide it.

type Context = { params: { id: string } };

const STATUS = { not_found: 404, not_allowed: 403, self_approval: 403, untrusted_email: 403, already_decided: 409, expired: 409 } as const;

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (!body || typeof body !== "object" || Array.isArray(body) || !isDecision(body.decision)) {
		return Response.json({ err: m.GATEWAY_APPROVAL_DECISION_INVALID }, { status: 400 });
	}
	if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > 500)) {
		return Response.json({ err: m.GATEWAY_APPROVAL_DECISION_INVALID }, { status: 400 });
	}
	const outcome = await decideApproval({
		id: params.id,
		decision: body.decision,
		userId: ctx.userId,
		via: "web",
		reason: typeof body.reason === "string" ? body.reason : "",
		tenantIds: [ctx.tenantId],
	});
	if (!outcome.ok) return Response.json({ err: refusalText(outcome) }, { status: STATUS[outcome.reason] });
	return Response.json({ data: outcome.approval });
}

export const POST = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access.write", POSTHandler)));
