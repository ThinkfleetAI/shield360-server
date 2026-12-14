import { NextRequest } from "next/server";
import getMessage from "@/constants/messages";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { inFlightCoverage } from "@/lib/platform/evaluation/in-flight/view";

// SHIELD: in-flight evaluation — the Evaluations page's coverage panel for the
// current environment: which mode applies, and what became of the spans an
// evaluation applied to in the period. Counts only; never content.

async function POSTHandler(request: NextRequest) {
	let body: Record<string, unknown>;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: getMessage().EVALUATION_IN_FLIGHT_INVALID_JSON }, { status: 400 });
	}
	const timeLimit = (body?.timeLimit || {}) as { start?: unknown; end?: unknown };
	const result = await inFlightCoverage(timeLimit.start, timeLimit.end);
	if ("status" in result) return Response.json({ err: result.err }, { status: result.status });
	return Response.json(result.data);
}

export const POST = withCurrentOrganisationPermission("evaluation.read", POSTHandler);
