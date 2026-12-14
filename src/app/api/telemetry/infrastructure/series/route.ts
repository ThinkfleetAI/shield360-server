import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { infraSeries } from "@/lib/infrastructure/read";
import { isInfraRange } from "@/lib/infrastructure/shared";
import { isInfraMetric } from "@/lib/infrastructure/sql";

export const dynamic = "force-dynamic";

// SHIELD: infrastructure — one metric over time for up to 10 hosts or
// containers (the busiest when none are named), and optionally the app's
// requests, error rate and p95 latency on the same axis.
// GET /api/telemetry/infrastructure/series?metric=cpu&range=6h&service=…&entity=web-1&entity=web-2&app=1

const TEXT = /^[^\u0000-\u001f]{1,200}$/;

async function GETHandler(request: Request) {
	const url = new URL(request.url);
	const metric = url.searchParams.get("metric");
	const range = url.searchParams.get("range");
	const service = url.searchParams.get("service");
	const entities = url.searchParams.getAll("entity").filter((e) => TEXT.test(e)).slice(0, 10);
	return withAlertScope(request, (scope) =>
		infraSeries(
			scope.databaseConfigId,
			isInfraMetric(metric) ? metric : "cpu",
			isInfraRange(range) ? range : "1h",
			{ service: service && TEXT.test(service) ? service : null },
			entities,
			url.searchParams.get("app") === "1"
		)
	);
}

export const GET = withRouteAccess("observability.read", GETHandler);
