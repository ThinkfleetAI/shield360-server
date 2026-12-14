import { withAccessLog } from "@/lib/audit/route";
import { getTraceSpanRecord } from "@/lib/platform/traces/read";
import { getEvaluationSummaryForSpanId } from "@/lib/platform/evaluation";
import { withRouteAccess } from "@/lib/access/route-access";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { withResolvedParams } from "@/lib/next/route-params";

async function GETHandler(request: Request, context: { params: { id: string } }) {
	const { id } = context.params || {};

	if (!id)
		return Response.json("No span id provided", {
			status: 400,
		});

	const url = new URL(request.url);
	const traceId = url.searchParams.get("traceId") || undefined;
	const environment =
		url.searchParams.get("environment") || getRequestEnvironment(request);

	const [spanRes, evalSummary] = await Promise.all([
		getTraceSpanRecord(id, { traceId, environment }),
		// SHIELD: the evaluation summary is an extra; failing it must not
		// fail the span and leave the detail panel blank.
		getEvaluationSummaryForSpanId(id).catch(() => null),
	]);

	const res: any = { ...spanRes };
	if (evalSummary && evalSummary.runCount > 0) {
		res.evaluationSummary = evalSummary;
	}
	return Response.json(res);
}

export const GET = withResolvedParams(withAccessLog("telemetry.span.read", withRouteAccess("traces.read", GETHandler, {
	requireDbConfig: true,
}), (_body, context) => ({
	targetType: "span",
	targetId: context?.params?.id,
})));
