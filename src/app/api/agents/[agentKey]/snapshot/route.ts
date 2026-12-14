import { getAgent } from "@/lib/platform/agents";
import { getLatestVersion } from "@/lib/platform/agents/snapshot";
import { withCacheHeaders } from "../../_cache";
import { withRouteAccess } from "@/lib/access/route-access";
// SHIELD: the app hub — the header's connection light, the same rule as the list's.
import { readHeartbeats, withConnection } from "@/lib/platform/agents/connection";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";

/**
 * Returns the agent + its latest version. Backed by `getAgent` and
 * `getLatestVersion`, each with their own SWR cache. We deliberately do
 * NOT wrap the composite in its own cache key — that would diverge from
 * the table's `/api/agents/[agentKey]` poll path, which already calls
 * `getAgent` directly. Both routes now share `agents:detail:*` so an
 * invalidation on materialize / click reflects in both views together.
 */
async function GETHandler(
	request: Request,
	{ params }: { params: Promise<{ agentKey: string }> }
) {
	const { agentKey } = await params;
	const [agent, version] = await Promise.all([
		getAgent({ agentKey }),
		getLatestVersion(agentKey),
	]);
	if (!agent) {
		return Response.json({ error: "Agent not found" }, { status: 404 });
	}
	const now = new Date();
	const [, tenantId] = await resolveCollectorTenant(request).catch(() => [null, null] as const);
	const [connected] = withConnection([agent], await readHeartbeats(tenantId, now), now);
	return withCacheHeaders({ data: { agent: connected, version } }, "detail");
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
