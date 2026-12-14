import { MetricParams, TimeLimit } from "@/lib/platform/common";
import { getEvaluationAnalytics } from "@/lib/platform/evaluation/analytics";
import { timeZoneOf } from "@/lib/timezone";
import {
	validateMetricsRequest,
	validateMetricsRequestType,
} from "@/helpers/server/platform";
import { NextRequest } from "next/server";
import { withModuleAccess } from "@/lib/modules/enforcement";

async function moduleGatedPOST(request: NextRequest) {
	let formData: Record<string, unknown>;
	try {
		formData = await request.json();
	} catch {
		return Response.json("Invalid JSON body", { status: 400 });
	}

	const timeLimit = formData.timeLimit as TimeLimit;
	const params: MetricParams = {
		timeLimit,
		selectedConfig: formData.selectedConfig,
		// SHIELD: buckets in the reader's zone, as the rest of the page shows times.
		timezone: timeZoneOf(formData),
	};

	const validationParam = validateMetricsRequest(
		params,
		validateMetricsRequestType.GET_EVALUATION_ANALYTICS
	);

	if (!validationParam.success) {
		return Response.json(validationParam.err, {
			status: 400,
		});
	}

	const res = await getEvaluationAnalytics(params);
	return Response.json(res);
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const POST = withModuleAccess(moduleGatedPOST);
