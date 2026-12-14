import { MetricParams, TimeLimit } from "@/lib/platform/common";
import { getLogs } from "@/lib/platform/logs/read";
import { withRouteAccess } from "@/lib/access/route-access";
import {
	validateMetricsRequest,
	validateMetricsRequestType,
} from "@/helpers/server/platform";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { parseJsonBody } from "@/utils/request-json";
import getMessage from "@/constants/messages";
// SHIELD: log stream — keyset paging from one line.
import { decodeLogCursor, isLogStreamDirection } from "@/lib/platform/logs/stream";

async function POSTHandler(request: Request) {
	// SHIELD: malformed JSON is a 400, not a 500.
	const parsed = await parseJsonBody<Record<string, any>>(
		request,
		getMessage().TELEMETRY_SOURCE_INVALID_JSON
	);
	if (!parsed.ok) return parsed.response;
	const formData: Record<string, any> =
		parsed.data && typeof parsed.data === "object" ? parsed.data : {};
	// SHIELD: log stream — `cursor` (from a row's streamCursor) and
	// `direction` (older | newer) continue the list from that line; anything
	// that is not a cursor this server issued is refused before any read.
	const cursor = decodeLogCursor(formData.cursor);
	const direction = formData.direction ?? "older";
	if (cursor === "invalid" || !isLogStreamDirection(direction)) {
		return Response.json({ err: getMessage().LOG_STREAM_CURSOR_INVALID }, { status: 400 });
	}
	const params: MetricParams = {
		timeLimit: formData.timeLimit as TimeLimit,
		limit: formData.limit || 25,
		offset: formData.offset || 0,
		selectedConfig: formData.selectedConfig || {},
		sorting: formData.sorting || {},
		environment:
			typeof formData.environment === "string"
				? formData.environment
				: getRequestEnvironment(request),
		...(typeof formData.sourceId === "string"
			? { sourceId: formData.sourceId }
			: {}),
		...(cursor ? { logCursor: cursor, logDirection: direction } : {}),
	};
	const validation = validateMetricsRequest(
		params,
		validateMetricsRequestType.GET_ALL
	);
	if (!validation.success) return Response.json(validation.err, { status: 400 });

	try {
		return Response.json(await getLogs(params));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return Response.json(
			{ err: message, code: "TELEMETRY_SOURCE_UNAVAILABLE" },
			{ status: 503 }
		);
	}
}

export const POST = withRouteAccess("logs.read", POSTHandler, {
	requireDbConfig: true,
});
