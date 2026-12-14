import { getTraceRecordByTraceId } from "@/lib/platform/traces/read";
import { withRouteAccess } from "@/lib/access/route-access";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { withResolvedParams } from "@/lib/next/route-params";

async function GETHandler(request: Request, context: { params: { id: string } }) {
	const { id } = context.params || {};

	if (!id)
		return Response.json("No parent span id provided", {
			status: 400,
		});

	const environment =
		new URL(request.url).searchParams.get("environment") ||
		getRequestEnvironment(request);
	const res: any = await getTraceRecordByTraceId(id, environment);
	return Response.json(res);
}

export const GET = withResolvedParams(withRouteAccess("traces.read", GETHandler, {
	requireDbConfig: true,
}));
