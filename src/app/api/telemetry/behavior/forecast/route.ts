import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { BEHAVIOR_HEADERS, withBehaviorScope } from "@/lib/behavior/scope";
import { forecastSignal, parseForecastQuery } from "@/lib/behavior/forecast";

export const dynamic = "force-dynamic";

// GET /api/telemetry/behavior/forecast?app=&signal=&horizonHours=[&threshold=][&sloTarget=]
//
// SHIELD: seasonal forecasting — where one app's signal is heading in the
// current environment, from the behavior engine's hourly series: history,
// a Holt-Winters forecast with its band, the first hour over a threshold,
// and for error rate with a target, the error budget's burn. One small read
// of the environment's own database.

async function GETHandler(request: Request) {
	const input = parseForecastQuery(new URL(request.url).searchParams);
	if (!input) return Response.json({ err: getMessage().FORECAST_INVALID_QUERY }, { status: 400, headers: BEHAVIOR_HEADERS });
	return withBehaviorScope(request, async (scope) => {
		const { liveTenantIO } = await import("@/lib/behavior/clickhouse");
		const io = await liveTenantIO(scope.databaseConfigId, AbortSignal.timeout(20_000), 1);
		return forecastSignal((q) => io.read(q.sql, q.params), input);
	});
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
