import { MetricParams, TimeLimit } from "@/lib/platform/common";
import getMessage from "@/constants/messages";
import { getEvaluationDetectedByType, isValidEvalType } from "@/lib/platform/evaluation";
import {
	validateMetricsRequest,
	validateMetricsRequestType,
} from "@/helpers/server/platform";
import { SERVER_EVENTS } from "@/constants/events";
import PostHogServer from "@/lib/posthog";
import { NextRequest } from "next/server";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { withResolvedParams } from "@/lib/next/route-params";

async function moduleGatedPOST(
	request: NextRequest,
	{ params: { evalType } }: { params: { evalType: string } }
) {
	const startTimestamp = Date.now();
	if (!isValidEvalType(evalType)) {
		return Response.json(getMessage().MALFORMED_INPUTS, { status: 400 });
	}
	let formData: { timeLimit?: TimeLimit; selectedConfig?: MetricParams["selectedConfig"] };
	try {
		formData = await request.json();
	} catch {
		return Response.json(getMessage().MALFORMED_INPUTS, { status: 400 });
	}
	if (!formData || typeof formData !== "object") {
		return Response.json(getMessage().MALFORMED_INPUTS, { status: 400 });
	}
	const timeLimit = formData.timeLimit as TimeLimit;

	const params: MetricParams = {
		timeLimit,
		selectedConfig: formData.selectedConfig,
	};

	const validationParam = validateMetricsRequest(
		params,
		validateMetricsRequestType.GET_TOTAL_EVALUATION_DETECTED
	);

	if (!validationParam.success)
		return Response.json(validationParam.err, {
			status: 400,
		});

	const res: any = await getEvaluationDetectedByType(params, evalType);
	PostHogServer.fireEvent({
		event: res.err ? SERVER_EVENTS.EVALUATION_LLM_RUN_FAILURE : SERVER_EVENTS.EVALUATION_LLM_RUN_SUCCESS,
		startTimestamp,
	});
	return Response.json(res);
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const POST = withResolvedParams(withModuleAccess(moduleGatedPOST));
