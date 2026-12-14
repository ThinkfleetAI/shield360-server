import getMessage from "@/constants/messages";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { ACTION_STATUSES, listActions, type ActionStatus } from "@/lib/platform/agent-gateway/protect/ledger";
import { adminContext } from "../../shared";

export const dynamic = "force-dynamic";

// SHIELD: Shield Protect — the action ledger.
// GET /api/agent-access/protect/actions?status=&agentId=&limit=

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const url = new URL(request.url);
	const status = url.searchParams.get("status") || undefined;
	const agentId = url.searchParams.get("agentId") || undefined;
	if ((status && !(ACTION_STATUSES as readonly string[]).includes(status)) || (agentId && !ID.test(agentId))) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const limit = Number(url.searchParams.get("limit") || 200);
	return Response.json({ data: await listActions(ctx.tenantId, { status: status as ActionStatus | undefined, agentId, limit: Number.isFinite(limit) ? limit : 200 }) }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = withCurrentOrganisationPermission("agent_access.read", GETHandler);
