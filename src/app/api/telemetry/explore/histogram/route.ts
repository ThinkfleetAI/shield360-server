import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { parseJsonBody } from "@/utils/request-json";
import getMessage from "@/constants/messages";
import { EXPLORE_SOURCE_ACCESS, parseExploreRequest } from "@/lib/platform/explore/request";
import { readExploreHistogram } from "@/lib/platform/explore/read";

// SHIELD: unified explore — log lines and spans over the window, in the same
// buckets, for the one histogram above the list. Same checks as the list.
async function POSTHandler(request: Request) {
	const parsed = await parseJsonBody<Record<string, any>>(request, getMessage().TELEMETRY_SOURCE_INVALID_JSON);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? parsed.data : {};
	const checked = parseExploreRequest(body, request, { paged: false });
	if (!checked.ok) return Response.json({ err: checked.err }, { status: checked.status });
	const { params, sources } = checked.value;
	for (const source of ["logs", "spans"] as const) {
		if (!sources[source]) continue;
		const denied = await requireRouteAccess(EXPLORE_SOURCE_ACCESS[source]);
		if (denied) return denied;
	}
	try {
		const result = await readExploreHistogram(params, sources);
		if (result.err) return Response.json({ err: result.err, code: "TELEMETRY_SOURCE_UNAVAILABLE" }, { status: 503 });
		return Response.json(result);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return Response.json({ err: message, code: "TELEMETRY_SOURCE_UNAVAILABLE" }, { status: 503 });
	}
}

export const POST = withRouteAccess("observability.read", POSTHandler, { requireDbConfig: true });
