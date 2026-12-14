import type { MetricParams, TimeLimit } from "@/lib/platform/common";
import { validateMetricsRequest, validateMetricsRequestType } from "@/helpers/server/platform";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { parseJsonBody } from "@/utils/request-json";
import getMessage from "@/constants/messages";

// SHIELD: log explorer — the facets, levels and patterns routes take the same
// body as the logs list (time range, filters, environment, source), so each
// panel reads exactly the rows the list shows.

export function logsExplorerHandler(read: (params: MetricParams, request: Request) => Promise<unknown>) {
	return async function POSTHandler(request: Request) {
		const parsed = await parseJsonBody<Record<string, unknown>>(request, getMessage().TELEMETRY_SOURCE_INVALID_JSON);
		if (!parsed.ok) return parsed.response;
		const formData: Record<string, any> = parsed.data && typeof parsed.data === "object" ? parsed.data : {};
		const params: MetricParams = {
			timeLimit: formData.timeLimit as TimeLimit,
			selectedConfig: formData.selectedConfig && typeof formData.selectedConfig === "object" ? formData.selectedConfig : {},
			environment: typeof formData.environment === "string" ? formData.environment : getRequestEnvironment(request),
			...(typeof formData.sourceId === "string" ? { sourceId: formData.sourceId } : {}),
		};
		const validation = validateMetricsRequest(params, validateMetricsRequestType.GET_ALL);
		if (!validation.success) return Response.json(validation.err, { status: 400 });
		try {
			const result = await read(params, request);
			// SHIELD: a reader may answer with its own Response (a refusal with its status).
			return result instanceof Response ? result : Response.json(result);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return Response.json({ err: message, code: "TELEMETRY_SOURCE_UNAVAILABLE" }, { status: 503 });
		}
	};
}
