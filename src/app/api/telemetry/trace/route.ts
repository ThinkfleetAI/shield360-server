import { MetricParams, TimeLimit } from "@/lib/platform/common";
import {
	getTraceFilterConfig,
	listTraceRecords,
	listTraceSummaries,
} from "@/lib/platform/traces/read";
import {
	validateMetricsRequest,
	validateMetricsRequestType,
} from "@/helpers/server/platform";
import { withRouteAccess } from "@/lib/access/route-access";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { parseJsonBody } from "@/utils/request-json";
import getMessage from "@/constants/messages";

async function POSTHandler(request: Request) {
	// SHIELD: malformed JSON is a 400, not a 500.
	const parsed = await parseJsonBody<Record<string, any>>(
		request,
		getMessage().TELEMETRY_SOURCE_INVALID_JSON
	);
	if (!parsed.ok) return parsed.response;
	const formData = parsed.data && typeof parsed.data === "object" ? parsed.data : {};
	const timeLimit = formData.timeLimit as TimeLimit;
	const limit = formData.limit || 10;
	const offset = formData.offset || 0;
	const selectedConfig = formData.selectedConfig || {};
	const sorting = formData.sorting || {};

	const params: MetricParams = {
		timeLimit,
		limit,
		offset,
		selectedConfig,
		sorting,
		...(typeof formData.sourceId === "string" ? { sourceId: formData.sourceId } : {}),
		environment:
			typeof formData.environment === "string"
				? formData.environment
				: getRequestEnvironment(request),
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
		const { searchParams } = new URL(request.url);
		const view = searchParams.get("view") || formData.view;
		const res: any =
			view === "traces"
				? await listTraceSummaries(params)
				: await listTraceRecords(params);

		const includeFilters =
			searchParams.get("includeFilters") === "true" ||
			formData.includeFilters === true;

		if (includeFilters && !res.err) {
			const configRes = await getTraceFilterConfig(params);
			res.pagination = { limit, offset, total: res.total || 0 };
			res.filters = (configRes.data as any)?.[0] || {};
		}

		return Response.json(res);
	} catch (error: any) {
		const message = error instanceof Error ? error.message : String(error);
		return Response.json(
			{ err: message, code: "TELEMETRY_SOURCE_UNAVAILABLE" },
			{ status: 503 }
		);
	}
}

export const POST = withRouteAccess("traces.read", POSTHandler, {
	requireDbConfig: true,
});
