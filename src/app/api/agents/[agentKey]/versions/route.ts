import { POLICY_VERSIONS } from "@/lib/platform/agents/cache";
import { scopedSwr } from "@/lib/platform/agents/cache-scope";
import { getVersions } from "@/lib/platform/agents/snapshot";
import { withCacheHeaders } from "../../_cache";
import { withRouteAccess } from "@/lib/access/route-access";

async function GETHandler(
	request: Request,
	{ params }: { params: Promise<{ agentKey: string }> }
) {
	const { agentKey } = await params;
	const url = new URL(request.url);
	const limitRaw = url.searchParams.get("limit");
	const limit = limitRaw ? Math.max(1, Math.min(Number(limitRaw), 200)) : 50;

	const versions = await scopedSwr("agents.versions", `${agentKey}:${limit}`, POLICY_VERSIONS, (dbConfigId) =>
		getVersions(agentKey, limit, dbConfigId)
	);
	return withCacheHeaders({ data: versions }, "versions");
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
