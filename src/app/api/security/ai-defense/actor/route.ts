import getMessage from "@/constants/messages";
import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { AID_ENTRY_ACCESS, aidAccessOf } from "@/lib/platform/ai-defense/access";
import { actorTimeline } from "@/lib/platform/ai-defense/actor";
import { ACTOR_ID, isActorKind } from "@/lib/platform/ai-defense/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/ai-defense/actor?kind=agent|inbound_operator&id=…
//
// SHIELD: AI Defense command center — one actor's last day for the
// drill-down: an agent identity's kill switch records, gateway calls,
// refused decisions and approvals, or an inbound agent operator's decisions.
// Postgres only, bounded. Needs agent_authorization.read (the Agent
// authorization pages it links to need it), whichever way the caller came in; the
// environment is the caller's own, and an actor of another environment is
// not found.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const kind = params.get("kind");
	const id = params.get("id") ?? "";
	if (!isActorKind(kind) || !ACTOR_ID.test(id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await aidAccessOf(request);
		if (!access.agents) return Response.json({ err: m.AID_PANEL_DENIED }, { status: 403, headers: NO_STORE });
		// An inbound operator is an external caller ("AI attacking you"): not in the agents-only view.
		if (kind === "inbound_operator" && !access.traffic) return Response.json({ err: m.AID_PANEL_DENIED }, { status: 403, headers: NO_STORE });
		const data = await actorTimeline(caller.env.databaseConfigId, kind, id);
		if (!data) return Response.json({ err: m.AID_ACTOR_NOT_FOUND }, { status: 404, headers: NO_STORE });
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`AI Defense drill-down failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.AID_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

// SHIELD: AI Defense command center — the runtime-protection view opens the
// full command center; agent_authorization.read alone opens the agents-only
// view (aidAccessOf narrows what is read and returned). Each path is a full
// route-access check, module gate included; neither refusal is softened.
const fullView = withRouteAccess(AID_ENTRY_ACCESS.full, GETHandler, { requireDbConfig: true });
const agentsView = withRouteAccess(AID_ENTRY_ACCESS.agents, GETHandler, { requireDbConfig: true });

export const GET = withAccessLog("security.ai_defense.actor.read", async (request: Request) => ((await requireRouteAccess(AID_ENTRY_ACCESS.full, request)) ? agentsView(request) : fullView(request)));
