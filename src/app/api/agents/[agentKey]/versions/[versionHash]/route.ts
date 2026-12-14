import { POLICY_VERSIONS } from "@/lib/platform/agents/cache";
import { scopedSwr } from "@/lib/platform/agents/cache-scope";
import { getVersion } from "@/lib/platform/agents/snapshot";
import { withCacheHeaders } from "../../../_cache";
import { withRouteAccess } from "@/lib/access/route-access";

async function GETHandler(
	_request: Request,
	{
		params,
	}: {
		params: Promise<{ agentKey: string; versionHash: string }>;
	}
) {
	const { agentKey, versionHash } = await params;
	const version = await scopedSwr("agents.version", `${agentKey}:${versionHash}`, POLICY_VERSIONS, (dbConfigId) =>
		getVersion(agentKey, versionHash, dbConfigId)
	);
	if (!version) {
		return Response.json({ error: "Version not found" }, { status: 404 });
	}
	return withCacheHeaders({ data: version }, "versions");
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
