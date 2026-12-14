import { withRouteAccess } from "@/lib/access/route-access";
import { getLogFacets } from "@/lib/platform/logs/read";
import { logsExplorerHandler } from "@/lib/platform/logs/explorer-route";

// SHIELD: log explorer — POST with the logs list's body (see explorer-route.ts).
export const POST = withRouteAccess("logs.read", logsExplorerHandler(getLogFacets), {
	requireDbConfig: true,
});
