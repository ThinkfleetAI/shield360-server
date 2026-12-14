import { POLICY_TOOLS } from "@/lib/platform/agents/cache";
import { scopedSwr } from "@/lib/platform/agents/cache-scope";
import { getLatestVersion } from "@/lib/platform/agents/snapshot";
import { withCacheHeaders } from "../../_cache";
import { withRouteAccess } from "@/lib/access/route-access";

async function GETHandler(
	_request: Request,
	{ params }: { params: Promise<{ agentKey: string }> }
) {
	const { agentKey } = await params;
	const tools = await scopedSwr("agents.tools", agentKey, POLICY_TOOLS, async (dbConfigId) => {
		const version = await getLatestVersion(agentKey, dbConfigId);
		return version?.tools || [];
	});
	return withCacheHeaders({ data: tools }, "versions");
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
