import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { maskTarget } from "@/lib/platform/response-rules/judge";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { parseSettingsInput } from "@/lib/security/defend/settings";
import { getDefendSettings, installedApps, recentEvents, saveDefendSettings } from "@/lib/security/defend/store";
import { rulesCaller } from "@/lib/security/rules/http";
import { allows } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: Defend — the console's view of the current environment's Defend
// (Security → Rules → Layer settings).
// GET  settings, the apps running Defend (fetched its policy in the last day),
//      the last day's counts and the latest events, trap hits and denials
//      first. Client addresses are masked unless the reader may see them.
// PUT  { trapAction?, trapTtlMinutes?, killSwitch? } — needs the rules' manage
//      permissions (Edge and RASP), since it changes what every app enforces.
// The environment is the caller's current one, never named by the request.

async function GETHandler(request: Request) {
	const [denied, caller] = await rulesCaller(request, false);
	if (denied) return denied;
	const db = caller.env.databaseConfigId;
	try {
		const seeIps = await canSeeClientIps(request);
		const [settings, apps, recent] = await Promise.all([getDefendSettings(db), installedApps(db), recentEvents(db, (ip) => (seeIps ? ip : maskTarget("client_ip", ip)))]);
		return Response.json({ settings, apps, ...recent, canManage: caller.canManage }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Defend view unavailable: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: getMessage().DEFEND_LOAD_FAILED }, { status: 503, headers: NO_STORE });
	}
}

async function PUTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const change = parseSettingsInput(parsed.body);
	if (!change) return Response.json({ err: getMessage().DEFEND_SETTINGS_INVALID }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await rulesCaller(request, true);
	if (denied) return denied;
	// SHIELD: Defend traps — automatic containment stops agents: it needs the permission to stop them.
	if (change.containAgents === true && !allows(caller.principal.permissions, "agent_authorization.manage")) {
		return Response.json({ err: getMessage().DEFEND_CONTAIN_FORBIDDEN }, { status: 403, headers: NO_STORE });
	}
	const settings = await saveDefendSettings(caller.env.databaseConfigId, caller.userId, change);
	return Response.json({ settings }, { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
