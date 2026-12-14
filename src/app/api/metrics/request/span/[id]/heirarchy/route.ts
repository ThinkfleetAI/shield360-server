import { getTraceHierarchy } from "@/lib/platform/traces/read";
import { withRouteAccess } from "@/lib/access/route-access";
import { getRequestEnvironment } from "@/constants/shield360-context";
import getMessage from "@/constants/messages";
import { withResolvedParams } from "@/lib/next/route-params";

// SHIELD: a page offset into a long trace is a plain non-negative integer.
const OFFSET = /^\d{1,9}$/;

async function GETHandler(request: Request, context: { params: { id: string } }) {
	const { id } = context.params || {};

	if (!id) {
		return Response.json("No span id provided", {
			status: 400,
		});
	}

	const url = new URL(request.url);
	const traceId = url.searchParams.get("traceId") || undefined;
	const environment =
		url.searchParams.get("environment") || getRequestEnvironment(request);
	const rawOffset = url.searchParams.get("offset");
	if (rawOffset !== null && !OFFSET.test(rawOffset)) {
		return Response.json(
			{ err: getMessage().OBSERVABILITY_HIERARCHY_INVALID_OFFSET },
			{ status: 400 }
		);
	}
	const offset = rawOffset === null ? undefined : Number(rawOffset);
	const res: any = await getTraceHierarchy(id, { traceId, environment, offset });
	return Response.json(res);
}

export const GET = withResolvedParams(withRouteAccess("traces.read", GETHandler, {
	requireDbConfig: true,
}));
