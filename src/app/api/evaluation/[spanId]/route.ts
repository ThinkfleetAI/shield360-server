import { getEvaluationsForSpanId, setEvaluationsForSpanId } from "@/lib/platform/evaluation";
import { SERVER_EVENTS } from "@/constants/events";
import PostHogServer from "@/lib/posthog";
import { NextRequest } from "next/server";
import { SHIELD360_CONTEXT_HEADERS } from "@/constants/shield360-context";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { withRouteAccess } from "@/lib/access/route-access";
import { withResolvedParams } from "@/lib/next/route-params";

async function moduleGatedGET(
	_: NextRequest,
	{ params }: { params: { spanId: string } }
) {
	const startTimestamp = Date.now();
	const { spanId } = params;

	const url = new URL(_.url);
	const environment = _.headers.get(SHIELD360_CONTEXT_HEADERS.environment) || undefined;
	const res: any = await getEvaluationsForSpanId(spanId, {
		traceId: url.searchParams.get("traceId") || undefined,
		environment,
	});
	PostHogServer.fireEvent({
		event: res.err ? SERVER_EVENTS.EVALUATION_GET_FAILURE : SERVER_EVENTS.EVALUATION_GET_SUCCESS,
		startTimestamp,
	});
	return Response.json(res);
}

async function handlePost(
	request: Request,
	{ params }: { params: { spanId: string } }
) {
	const startTimestamp = Date.now();

	const { spanId } = params;

	const url = new URL(request.url);
	const environment = request.headers.get(SHIELD360_CONTEXT_HEADERS.environment) || undefined;
	let res: any;
	try {
		res = await setEvaluationsForSpanId(spanId, {
			traceId: url.searchParams.get("traceId") || undefined,
			environment,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error("[evaluation] run request failed", {
			spanId,
			traceId: url.searchParams.get("traceId") || null,
			error: message,
		});
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.EVALUATION_CREATE_FAILURE,
			startTimestamp,
		});
		return Response.json(
			{ err: message },
			{ status: message.toLowerCase().includes("trace") ? 404 : 400 }
		);
	}
	PostHogServer.fireEvent({
		event: res.err ? SERVER_EVENTS.EVALUATION_CREATE_FAILURE : SERVER_EVENTS.EVALUATION_CREATE_SUCCESS,
		startTimestamp,
	});
	return Response.json(res);
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
// SHIELD: security — running evaluations spends the project's model key, so
// it needs the run permission; reading results needs the read one. Both used
// to answer any signed-in member (or API key) of the project.
export const POST = withResolvedParams(withModuleAccess(withRouteAccess("evaluation.run", withDemoReadOnly(handlePost, { ai: true }))));

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const GET = withResolvedParams(withModuleAccess(withRouteAccess("evaluation.read", moduleGatedGET)));
