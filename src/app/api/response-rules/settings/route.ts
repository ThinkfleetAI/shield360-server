import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { invalid, malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { parseSettingsBody } from "@/lib/platform/response-rules/shared";
import { getResponseSettings, saveResponseSettings } from "@/lib/platform/response-rules/store";
import { currentPrincipal } from "@/lib/rbac/permissions";
import getMessage from "@/constants/messages";

export const dynamic = "force-dynamic";

// SHIELD: response rules — the organisation's AI auto-block setting (every
// project and environment inherits it). Off for a new organisation. Both
// check the organisation role alone; the organisation is the caller's
// current one, never named by the request.

async function placeCaller(request: Request) {
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return null;
	return { organisationId: principal.organisationId, userId: principal.userId };
}

async function GETHandler(request: Request) {
	const caller = await placeCaller(request);
	if (!caller) return Response.json({ err: getMessage().NO_ORGANISATION_SELECTED }, { status: 403, headers: NO_STORE });
	return Response.json(await getResponseSettings(caller.organisationId), { headers: NO_STORE });
}

async function PUTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const settings = parseSettingsBody(parsed.body);
	if (!settings.ok) return invalid(settings.field);
	const caller = await placeCaller(request);
	if (!caller?.userId) return Response.json({ err: getMessage().NO_ORGANISATION_SELECTED }, { status: 403, headers: NO_STORE });
	const saved = await saveResponseSettings(caller.organisationId, caller.userId, settings.settings);
	await recordAuditEvent({
		action: "response_rule.settings.update",
		targetType: "response_settings",
		targetId: caller.organisationId,
		metadata: { aiAutoBlock: saved.aiAutoBlock, aiThreshold: saved.aiThreshold, aiActions: saved.aiActions.join(",") },
	}).catch(() => undefined);
	return Response.json(saved, { headers: NO_STORE });
}

export const GET = withRouteAccess("collector.read", GETHandler, { organisationWide: true });
export const PUT = withAudit(withRouteAccess("collector.manage", PUTHandler, { organisationWide: true }));
