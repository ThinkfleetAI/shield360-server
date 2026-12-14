import { withRouteAccess } from "@/lib/access/route-access";
import { handleUsage } from "@/lib/ingest-controls/server";

export const dynamic = "force-dynamic";

// SHIELD: ingest caps — the usage meter: telemetry counted at ingest this month, by signal, day and service.
async function GETHandler(request: Request) {
	return handleUsage(request);
}

export const GET = withRouteAccess("observability.read", GETHandler);
