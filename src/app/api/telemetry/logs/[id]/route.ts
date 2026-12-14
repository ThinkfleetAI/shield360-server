import { getLogByRowId } from "@/lib/platform/logs/read";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { withRouteAccess } from "@/lib/access/route-access";
import { withResolvedParams } from "@/lib/next/route-params";

async function GETHandler(
	request: Request,
	{ params }: { params: { id: string } }
) {
	const url = new URL(request.url);
	// The log panel sends `ts`; accept both rather than silently losing the
	// hint that bounds the lookup.
	const aroundTimestamp =
		url.searchParams.get("aroundTimestamp") ||
		url.searchParams.get("ts") ||
		undefined;
	const sourceId = url.searchParams.get("sourceId") || undefined;
	// SHIELD: application logs — the row's service and trace, from the list,
	// keep the lookup to a small range of otel_logs (validated and bound there).
	const serviceName = url.searchParams.get("svc") || undefined;
	const traceId = url.searchParams.get("trace") || undefined;
	const environment =
		url.searchParams.get("environment") ||
		getRequestEnvironment(request) ||
		undefined;

	try {
		return Response.json(
			await getLogByRowId(params.id, {
				aroundTimestamp,
				serviceName,
				traceId,
				sourceId: sourceId || undefined,
				environment: environment || undefined,
			})
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return Response.json(
			{ err: message, code: "TELEMETRY_SOURCE_UNAVAILABLE" },
			{ status: 503 }
		);
	}
}

export const GET = withResolvedParams(withRouteAccess("logs.read", GETHandler, {
	requireDbConfig: true,
}));
