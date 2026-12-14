import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { readOptionalJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { AlertError } from "@/lib/alerts/scope";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { investigate } from "@/lib/problems/investigation";
import { explainInvestigation } from "@/lib/problems/investigation-rex";
import { parseEventId } from "@/lib/problems/investigation-shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: problem investigation — one problem's timeline entry or signal, dug into.
//
// GET  /api/telemetry/problems/[id]/investigation?event=root|<type>:<sourceId>
//      the evidence for the panel it opens (observability.read): the problem
//      is found in the caller's organization, project and environment first
//      (another's is a 404), every read is bounded (lib/problems/investigation.ts).
//      Raw log lines are left out unless the caller may also read logs.
// POST /api/telemetry/problems/[id]/investigation?event=root
//      Rex explains the root's evidence (alerts.manage, like the problem
//      summary): advisory, under the analyst's switch, budget and caps; a
//      refusal answers 200 with its reason. Malformed JSON is a 400.
//
// A missing or malformed event is a 400; an event the problem does not have is a 404.

const eventOf = (request: Request) => new URL(request.url).searchParams.get("event");
const badEvent = () => Response.json({ err: getMessage().PROBLEM_INV_INVALID_EVENT }, { status: 400 });

async function canReadLogs(request: Request): Promise<boolean> {
	const principal = await currentPrincipal(request).catch(() => null);
	return !!principal && allows(principal.permissions, "logs.read");
}

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const event = eventOf(request);
	if (!parseEventId(event)) return badEvent();
	const id = await routeId(context);
	return withAlertScope(request, async (scope) => (await investigate(scope, id, event, { canReadLogs: await canReadLogs(request) })).investigation);
}

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad] = await readOptionalJsonBody(request);
	if (bad) return bad;
	const event = eventOf(request);
	if (parseEventId(event)?.kind !== "root") return badEvent();
	const id = await routeId(context);
	return withAlertScope(request, async (scope) => {
		// The same read as the panel's (and its cache); the brief never carries a log line.
		const { problem, investigation } = await investigate(scope, id, event, { canReadLogs: await canReadLogs(request) });
		if (investigation.kind !== "root") throw new AlertError(getMessage().PROBLEM_INV_INVALID_EVENT, 400);
		return explainInvestigation(scope, problem, investigation);
	});
}

export const GET = withResolvedParams(withRouteAccess("observability.read", GETHandler));
export const POST = withResolvedParams(withRouteAccess("alerts.manage", withDemoReadOnly(POSTHandler, { ai: true })));
