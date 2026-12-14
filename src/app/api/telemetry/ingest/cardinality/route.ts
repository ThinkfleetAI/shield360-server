import { withRouteAccess } from "@/lib/access/route-access";
import { handleCardinality } from "@/lib/ingest-controls/server";

export const dynamic = "force-dynamic";

// SHIELD: ingest caps — metrics by series count, the labels driving it, and log attributes (bounded, cached reads).
async function GETHandler(request: Request) {
	return handleCardinality(request);
}

export const GET = withRouteAccess("observability.read", GETHandler);
