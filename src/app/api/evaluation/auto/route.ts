import { SERVER_EVENTS } from "@/constants/events";
import { autoEvaluate } from "@/lib/platform/evaluation";
import PostHogServer from "@/lib/posthog";
import { NextRequest } from "next/server";
import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import getMessage from "@/constants/messages";

// SHIELD: security — the scheduled evaluation run (scripts/evaluation/auto.js)
// is a cron job and answers to the cron secret alone. It used to be wrapped in
// a member permission instead: the cron call (no session) was refused, and a
// signed-in member or API key could name any evaluation config by id, in any
// organisation, and spend that tenant's model key on it.
async function POSTHandler(request: NextRequest) {
	if (!isValidCronJobRequest(request)) {
		return Response.json({ err: getMessage().UNAUTHORIZED_USER, success: false }, { status: 403 });
	}
	const startTimestamp = Date.now();
	let formData: { evaluationConfigId?: unknown; cronId?: unknown };
	try {
		formData = await request.json();
	} catch {
		return Response.json({ err: getMessage().MALFORMED_INPUTS, success: false }, { status: 400 });
	}
	if (!formData || typeof formData.evaluationConfigId !== "string" || typeof formData.cronId !== "string") {
		return Response.json({ err: getMessage().MALFORMED_INPUTS, success: false }, { status: 400 });
	}
	const result = await autoEvaluate({ evaluationConfigId: formData.evaluationConfigId, cronId: formData.cronId });
	PostHogServer.fireEvent({
		event: result.success
			? SERVER_EVENTS.EVALUATION_AUTO_SUCCESS
			: SERVER_EVENTS.EVALUATION_AUTO_FAILURE,
		startTimestamp,
	});
	return Response.json(result);
}

export const POST = POSTHandler;
