import { NextRequest } from "next/server";
import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { MetricParams, TimeLimit } from "@/lib/platform/common";
import { getEvaluationApps } from "@/lib/platform/evaluation/analytics";
import { validateMetricsRequest, validateMetricsRequestType } from "@/helpers/server/platform";

export const dynamic = "force-dynamic";

// POST /api/evaluation/apps
//
// SHIELD: security per app — the apps (service.name) with evaluations in the
// window, for the Evaluations page's app picker. Names only.

async function POSTHandler(request: NextRequest) {
	let body: Record<string, unknown>;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	}
	const params: MetricParams = { timeLimit: body?.timeLimit as TimeLimit };
	const valid = validateMetricsRequest(params, validateMetricsRequestType.GET_EVALUATION_ANALYTICS);
	if (!valid.success) return Response.json({ err: valid.err }, { status: 400 });
	const { data, err } = await getEvaluationApps(params);
	if (err) return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	return Response.json({ data });
}

export const POST = withRouteAccess("evaluation.read", POSTHandler);
