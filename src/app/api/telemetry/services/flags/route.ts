import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { appFlags, isAppFlagRange } from "@/lib/platform/flags/app-flags";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — the flags one app evaluated, per variation, from its spans.
// GET /api/telemetry/services/flags?service=…&range=1h|24h|7d

const SERVICE = /^[^\u0000-\u001f]{1,200}$/;

async function GETHandler(request: Request) {
	const url = new URL(request.url);
	const service = url.searchParams.get("service");
	if (!service || !SERVICE.test(service)) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const range = url.searchParams.get("range");
	return withAlertScope(request, (scope) => appFlags(scope.databaseConfigId, service, isAppFlagRange(range) ? range : "24h"));
}

export const GET = withRouteAccess("observability.read", GETHandler);
