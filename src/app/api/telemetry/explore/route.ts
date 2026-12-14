import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { parseJsonBody } from "@/utils/request-json";
import getMessage from "@/constants/messages";
import { EXPLORE_SOURCE_ACCESS, parseExploreRequest } from "@/lib/platform/explore/request";
import { readExplorePage } from "@/lib/platform/explore/read";
import { encodeExploreCursor } from "@/lib/platform/explore/merge";

// SHIELD: unified explore — one page of log lines and spans, newest first.
// The route needs the telemetry view; each source then needs the permission
// its own list route asks for (logs.read, traces.read), and the project's own
// database config. Every read is bounded by the window and a LIMIT.
async function POSTHandler(request: Request) {
	const parsed = await parseJsonBody<Record<string, any>>(request, getMessage().TELEMETRY_SOURCE_INVALID_JSON);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? parsed.data : {};
	const checked = parseExploreRequest(body, request, { paged: true });
	if (!checked.ok) return Response.json({ err: checked.err }, { status: checked.status });
	const { params, sources, cursor, limit } = checked.value;
	for (const source of ["logs", "spans"] as const) {
		if (!sources[source]) continue;
		const denied = await requireRouteAccess(EXPLORE_SOURCE_ACCESS[source]);
		if (denied) return denied;
	}
	try {
		const page = await readExplorePage(params, sources, cursor, limit);
		if (page.err) return Response.json({ err: page.err, code: "TELEMETRY_SOURCE_UNAVAILABLE" }, { status: 503 });
		return Response.json({
			err: null,
			rows: page.rows,
			nextCursor: page.nextCursor ? encodeExploreCursor(page.nextCursor) : null,
			errors: page.errors,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return Response.json({ err: message, code: "TELEMETRY_SOURCE_UNAVAILABLE" }, { status: 503 });
	}
}

export const POST = withRouteAccess("observability.read", POSTHandler, { requireDbConfig: true });
