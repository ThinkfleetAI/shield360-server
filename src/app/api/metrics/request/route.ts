import { MetricParams, TimeLimit } from "@/lib/platform/common";
import { listTraceRecords, listTraceSummaries } from "@/lib/platform/traces/read";
import {
	validateMetricsRequest,
	validateMetricsRequestType,
} from "@/helpers/server/platform";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseJsonBody } from "@/utils/request-json";
import { parseListCursor } from "@/lib/platform/request/list-page";
import getMessage from "@/constants/messages";
import { getRequestEnvironment } from "@/constants/shield360-context";

async function POSTHandler(request: Request) {
	// SHIELD: malformed JSON and a forged page cursor are a 400, not a 500.
	const parsed = await parseJsonBody<Record<string, any>>(
		request,
		getMessage().TELEMETRY_SOURCE_INVALID_JSON
	);
	if (!parsed.ok) return parsed.response;
	const formData = parsed.data && typeof parsed.data === "object" ? parsed.data : {};
	// SHIELD: `view=traces` lists one row per trace (offset paging, no cursor).
	const traceView = new URL(request.url).searchParams.get("view") === "traces";
	const cursor = traceView ? null : parseListCursor(formData.cursor);
	if (cursor === "invalid") {
		return Response.json({ err: getMessage().TELEMETRY_LIST_INVALID_CURSOR }, { status: 400 });
	}
	const timeLimit = formData.timeLimit as TimeLimit;
	const limit = formData.limit || 10;
	const offset = formData.offset || 0;
	const selectedConfig = formData.selectedConfig || {};
	const sorting = formData.sorting || {};

	const params: MetricParams = {
		timeLimit,
		limit,
		offset,
		...(cursor ? { cursor } : {}),
		selectedConfig,
		sorting,
		...(typeof formData.sourceId === "string" ? { sourceId: formData.sourceId } : {}),
		environment:
			typeof formData.environment === "string"
				? formData.environment
				: getRequestEnvironment(request),
		// SHIELD: a list the browser gives up on is cancelled on ClickHouse too.
		...(request.signal ? { signal: request.signal } : {}),
	};

	const validationParam = validateMetricsRequest(
		params,
		validateMetricsRequestType.GET_ALL
	);

	if (!validationParam.success)
		return Response.json(validationParam.err, {
			status: 400,
		});

	try {
		const res: any = traceView
			? await listTraceSummaries(params)
			: await listTraceRecords(params);
		return Response.json(res);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return Response.json(
			{ err: message, code: "TELEMETRY_SOURCE_UNAVAILABLE" },
			{ status: 503 }
		);
	}

}

export const POST = withRouteAccess("traces.read", POSTHandler, { requireDbConfig: true });
