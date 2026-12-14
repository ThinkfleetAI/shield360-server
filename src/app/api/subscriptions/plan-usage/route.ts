import { requireCollectorSession } from "@/lib/platform/collector/session";
import { loadPlanStatus } from "@/lib/platform/ai-plan/status";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: each Claude account's five-hour and weekly limits and extra usage,
// as Claude Code last reported them, and each machine's plan-usage health.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json(await loadPlanStatus(session.databaseConfigId));
}

export const GET = withCurrentOrganisationPermission("costs.read", GETHandler);
