import { MetricParams, TimeLimit } from "@/lib/platform/common";
import { getTraceSummary } from "@/lib/platform/traces/read";
import { getLogsSummary } from "@/lib/platform/logs/read";
import { getMetricsSummary } from "@/lib/platform/metrics/read";
import {
	requireRouteAccess,
	withRouteAccess,
	type RouteAccessKey,
} from "@/lib/access/route-access";
import {
	validateMetricsRequest,
	validateMetricsRequestType,
} from "@/helpers/server/platform";
import { getRequestEnvironment } from "@/constants/shield360-context";
import asaw from "@/utils/asaw";
import { timeZoneOf } from "@/lib/timezone";
import { parseJsonBody } from "@/utils/request-json";
import getMessage from "@/constants/messages";
import { withResolvedParams } from "@/lib/next/route-params";

const VALID_SIGNALS = new Set(["traces", "exceptions", "logs", "metrics"]);
const SIGNAL_ACCESS: Record<string, RouteAccessKey> = {
	traces: "traces.read",
	exceptions: "traces.read",
	logs: "logs.read",
	metrics: "metrics.read",
};

/** Route each signal's summary through its per-signal read facade. */
function summaryForSignal(signal: string, params: MetricParams, aggregateTraces = false) {
	if (signal === "logs") return getLogsSummary(params);
	if (signal === "metrics") return getMetricsSummary(params);
	return getTraceSummary(params, signal as "traces" | "exceptions", aggregateTraces);
}

async function POSTHandler(
	request: Request,
	{ params }: { params: { signal: string } }
) {
	if (!VALID_SIGNALS.has(params.signal)) {
		return Response.json({ err: "Invalid signal" }, { status: 400 });
	}
	const denied = await requireRouteAccess(SIGNAL_ACCESS[params.signal]);
	if (denied) return denied;

	// SHIELD: malformed JSON is a 400, not a 500.
	const parsed = await parseJsonBody<Record<string, any>>(
		request,
		getMessage().TELEMETRY_SOURCE_INVALID_JSON
	);
	if (!parsed.ok) return parsed.response;
	const formData = parsed.data && typeof parsed.data === "object" ? parsed.data : {};
	const { searchParams } = new URL(request.url);
	const metricParams: MetricParams = {
		timeLimit: formData.timeLimit as TimeLimit,
		selectedConfig: formData.selectedConfig || {},
		...(typeof formData.sourceId === "string" ? { sourceId: formData.sourceId } : {}),
		environment:
			typeof formData.environment === "string"
				? formData.environment
				: getRequestEnvironment(request),
		// SHIELD: buckets in the reader's zone, as the lists beside the chart are.
		timezone: timeZoneOf(formData),
		// SHIELD: a chart the browser gives up on is cancelled on ClickHouse too.
		...(request.signal ? { signal: request.signal } : {}),
	};

	const validation = validateMetricsRequest(
		metricParams,
		validateMetricsRequestType.GET_ALL
	);
	if (!validation.success) return Response.json(validation.err, { status: 400 });

	try {
		return Response.json(await summaryForSignal(params.signal, metricParams, searchParams.get("view") === "traces"));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return Response.json(
			{ err: message, code: "TELEMETRY_SOURCE_UNAVAILABLE" },
			{ status: 503 }
		);
	}
}

export const POST = withResolvedParams(withRouteAccess("observability.read", POSTHandler, {
	requireDbConfig: true,
}));
