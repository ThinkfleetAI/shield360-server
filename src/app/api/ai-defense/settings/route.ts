import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { mayContain } from "@/lib/platform/detections/contain-access";
import { invalid, malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { parseAiDefenseSettings, raisesAgentPower } from "@/lib/platform/rogue/shared";
import { getAiDefenseSettings, saveAiDefenseSettings } from "@/lib/platform/rogue/store";
import { currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — the organization's containment settings (every project
// and environment inherits them). Reading needs collector.read; changing
// needs collector.manage, checked against the organization role. A change
// that gives automatic agent containment more power (a mode that acts, a
// lower threshold, the kill switch, an agent off the exempt list) also needs
// the kill switch's own permission: the run acts with the saver's authority.

async function GETHandler(request: Request) {
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return Response.json({ err: getMessage().NO_ORGANISATION_SELECTED }, { status: 403, headers: NO_STORE });
	return Response.json(await getAiDefenseSettings(principal.organisationId), { headers: NO_STORE });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId || !principal.userId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403, headers: NO_STORE });
	const before = await getAiDefenseSettings(principal.organisationId);
	const settings = parseAiDefenseSettings(parsed.body, before);
	if (!settings.ok) return invalid(settings.field);
	if (raisesAgentPower(before, settings.settings) && !mayContain(principal)) return Response.json({ err: m.AIDR_NEEDS_KILL_PERMISSION }, { status: 403, headers: NO_STORE });
	const saved = await saveAiDefenseSettings(principal.organisationId, principal.userId, settings.settings);
	await recordAuditEvent({
		action: "ai_defense.settings.update",
		targetType: "ai_defense_settings",
		targetId: principal.organisationId,
		metadata: {
			agentMode: saved.agentMode,
			agentThreshold: saved.agentThreshold,
			agentKill: saved.agentKill,
			exemptAgents: saved.exemptAgentIds.length,
			chainMode: saved.chainMode,
			chainThreshold: saved.chainThreshold,
			chainAction: saved.chainAction,
			chainTtlMinutes: saved.chainTtlMinutes,
			maxActionsPerRun: saved.maxActionsPerRun,
		},
	}).catch(() => undefined);
	return Response.json(saved, { headers: NO_STORE });
}

export const GET = withRouteAccess("collector.read", GETHandler, { organisationWide: true });
export const PUT = withAudit(withRouteAccess("collector.manage", PUTHandler, { organisationWide: true }));
