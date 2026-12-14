import getMessage from "@/constants/messages";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { listApprovals, type ApprovalStatus } from "@/lib/platform/agent-gateway/approvals/requests";
import { adminContext } from "../shared";

export const dynamic = "force-dynamic";

// SHIELD: Copilot integration.
// GET /api/agent-access/approvals?status=open|pending|approved|rejected|expired|used
// Gateway tool calls waiting for, or given, a decision in this environment.

const STATUSES = new Set(["open", "pending", "approved", "rejected", "expired", "used", "stale"]);

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const status = new URL(request.url).searchParams.get("status");
	if (status && !STATUSES.has(status)) return Response.json({ err: getMessage().GATEWAY_APPROVAL_STATUS_INVALID }, { status: 400 });
	return Response.json({ data: await listApprovals(ctx.tenantId, { status: (status || undefined) as ApprovalStatus | "open" | undefined }) });
}

export const GET = withCurrentOrganisationPermission("agent_access.read", GETHandler);
