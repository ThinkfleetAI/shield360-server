import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { isTriageSignal, parseTriageTarget } from "@/lib/platform/triage/model";
import { readTriage } from "@/lib/platform/triage/read";
import { parseModeRequest } from "@/lib/platform/triage/request";

// SHIELD: log triage — POST { …the list's body, signal: "logs" | "traces",
// target?: { kind: "errors" } | { kind: "clause", clause } }. Which values of
// which fields set the target records apart from the rest under the same
// filter. Malformed input is a 400 before any read; the reads are sampled,
// time-bounded and budgeted (lib/platform/triage/read.ts).

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseModeRequest(request);
	if (!parsed.ok) return parsed.response;
	const { body, params } = parsed;
	if (!isTriageSignal(body.signal)) return Response.json({ err: m.LOG_MODES_INVALID }, { status: 400 });
	const target = parseTriageTarget(body.target, body.signal);
	if (!target.ok) return Response.json({ err: m.LOG_TRIAGE_INVALID_TARGET }, { status: 400 });
	return Response.json(await readTriage(body.signal, params, target.target));
}

export const POST = withRouteAccess("observability.read", POSTHandler, { requireDbConfig: true });
