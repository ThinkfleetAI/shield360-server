import getMessage from "@/constants/messages";
import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { AID_ENTRY_ACCESS, aidAccessOf, reachesPanel } from "@/lib/platform/ai-defense/access";
import { aiDefenseSnapshot } from "@/lib/platform/ai-defense/read";
import { isAidPanel, type AidPanel } from "@/lib/platform/ai-defense/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/ai-defense[?panels=attackers,roster,queue,incidents]
//
// SHIELD: AI Defense command center — everything Security → AI Defense
// shows, in one read: who is attacking with AI (client types, blocks and
// challenges, trap and decoy hits, WAF and RASP attacks), the organization's
// own agents (roster, gateway activity, Protect decisions, kill switches,
// spend against budget) and the decisions waiting for a person. The
// environment is the caller's current one, checked to belong to their
// organization; nothing in the request names one. Each panel only where the
// caller's role reaches the page it summarises; a panel asked for by name
// that the role does not reach is refused (403). Answers come from a short
// cache shared by the environment (lib/platform/ai-defense/read.ts).
// Someone with agent_authorization.read but not the runtime-protection view
// gets the agents-only view: "Your AI" and nothing else; every other panel is
// denied, and asking for one by name is refused.

function parsePanels(raw: string | null): AidPanel[] | null | "invalid" {
	if (raw === null || raw === "") return null;
	const parts = raw.split(",").map((p) => p.trim());
	if (parts.length > 8 || !parts.every(isAidPanel)) return "invalid";
	return Array.from(new Set(parts as AidPanel[]));
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const panels = parsePanels(new URL(request.url).searchParams.get("panels"));
	if (panels === "invalid") return Response.json({ err: m.AID_PANEL_INVALID }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await aidAccessOf(request);
		if (panels && panels.some((p) => !reachesPanel(access, p))) return Response.json({ err: m.AID_PANEL_DENIED }, { status: 403, headers: NO_STORE });
		const data = await aiDefenseSnapshot(caller.env, access);
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`AI Defense command center failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.AID_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

// SHIELD: AI Defense command center — the runtime-protection view opens the
// full command center; agent_authorization.read alone opens the agents-only
// view (aidAccessOf narrows what is read and returned). Each path is a full
// route-access check, module gate included; neither refusal is softened.
const fullView = withRouteAccess(AID_ENTRY_ACCESS.full, GETHandler, { requireDbConfig: true });
const agentsView = withRouteAccess(AID_ENTRY_ACCESS.agents, GETHandler, { requireDbConfig: true });

export const GET = withAccessLog("security.ai_defense.read", async (request: Request) => ((await requireRouteAccess(AID_ENTRY_ACCESS.full, request)) ? agentsView(request) : fullView(request)));
