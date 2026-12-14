import { withRouteAccess } from "@/lib/access/route-access";
import { logsExplorerHandler } from "@/lib/platform/logs/explorer-route";
import { readTraceFacets } from "@/lib/platform/traces/facets-read";

// SHIELD: traces explorer — POST with the traces list's body (time range, filters, environment, source).
export const POST = withRouteAccess("observability.read", logsExplorerHandler(readTraceFacets), {
	requireDbConfig: true,
});
