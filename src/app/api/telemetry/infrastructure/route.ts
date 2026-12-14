import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { infraOverview } from "@/lib/infrastructure/read";
import { isInfraRange } from "@/lib/infrastructure/shared";

export const dynamic = "force-dynamic";

// SHIELD: infrastructure — hosts, containers and processes of the caller's
// project and environment, with their latest CPU, memory, disk and network.
// GET /api/telemetry/infrastructure?range=1h|6h|24h|7d&service=…

const SERVICE = /^[^\u0000-\u001f]{1,200}$/;

async function GETHandler(request: Request) {
	const url = new URL(request.url);
	const range = url.searchParams.get("range");
	const service = url.searchParams.get("service");
	return withAlertScope(request, (scope) =>
		infraOverview(scope.databaseConfigId, isInfraRange(range) ? range : "1h", { service: service && SERVICE.test(service) ? service : null })
	);
}

export const GET = withRouteAccess("observability.read", GETHandler);
