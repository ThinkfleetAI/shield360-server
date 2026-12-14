import { withRouteAccess } from "@/lib/access/route-access";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { getCurrentProjectForOrganisation } from "@/lib/organisation";
import { isLiveWindow, organisationTrafficSources } from "@/lib/platform/traffic/organisation";
import { getLiveNodeDetail, parseLiveNodeRef } from "@/lib/platform/traffic/node-detail";
import { agentsLogger } from "@/lib/platform/agents/logger";
import getMessage from "@/constants/messages";

/**
 * GET /api/traffic/live/node?window=5m&type=agent|computer|target&...
 *
 * Everything about one node of the live map over the window. Read through the
 * caller's own list of project databases, exactly as the map is; an agent or
 * computer naming any other database is answered as not found. A computer, or
 * collector data about a target, needs the role to view computers and people.
 * The coding sessions behind an agent or computer need the role to view coding
 * agents, and name their person only for a role that may view people.
 */
async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const liveWindow = params.get("window") ?? "5m";
	if (!isLiveWindow(liveWindow)) return Response.json({ err: m.TRAFFIC_ERROR_INVALID_LIVE_WINDOW }, { status: 400 });
	const parsed = parseLiveNodeRef(params);
	if (!parsed.ok) return Response.json({ err: parsed.error }, { status: 400 });

	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	if (principal.kind !== "user") return Response.json({ err: m.TRAFFIC_ERROR_SESSION_REQUIRED }, { status: 403 });

	const includeCollector = allows(principal.permissions, "collector.read");
	const includeSessions = allows(principal.permissions, "coding_agents.read");
	if (parsed.value.type === "computer" && !includeCollector) {
		return Response.json({ err: m.TRAFFIC_ERROR_COMPUTERS_FORBIDDEN }, { status: 403 });
	}

	try {
		const currentProject = await getCurrentProjectForOrganisation(principal.organisationId).catch(() => null);
		const sources = await organisationTrafficSources({
			userId: principal.userId,
			organisationId: principal.organisationId,
			currentProjectId: currentProject?.id ?? null,
		});
		const detail = await getLiveNodeDetail(parsed.value, liveWindow, sources, includeCollector, { includeSessions });
		if (!detail) return Response.json({ err: m.TRAFFIC_ERROR_NODE_NOT_FOUND }, { status: 404 });
		return Response.json({ data: detail }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		agentsLogger.error("organisation_traffic_node_failed", { err });
		return Response.json({ err: m.TRAFFIC_ERROR_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler);
