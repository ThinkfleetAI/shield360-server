import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { getLogMetric } from "@/lib/platform/logs/metrics/store";
import { isLogMetricRange, readLogMetricPoints } from "@/lib/platform/logs/metrics/points";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/telemetry/logs/metrics/{id}/points?range=1h|24h|7d — one
// log-based metric's points per group, from the environment's own ClickHouse.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function GETHandler(request: Request, context: { params: { id: string } }) {
	const m = getMessage();
	const range = new URL(request.url).searchParams.get("range") || "24h";
	if (!ID.test(context.params.id) || !isLogMetricRange(range)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(
		request,
		async (scope) => {
			// The metric must be this environment's; the points are read from its own database.
			const metric = await getLogMetric(scope, context.params.id);
			return { range, series: await readLogMetricPoints(scope.databaseConfigId, metric.id, range) };
		},
		200,
		m.LOG_METRIC_FAILED
	);
}

export const GET = withResolvedParams(withRouteAccess("logs.read", GETHandler));
