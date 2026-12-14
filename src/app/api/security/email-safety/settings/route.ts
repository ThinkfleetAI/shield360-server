import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { parseEmailSafetySettings, turnedOn } from "@/lib/security/email-safety/settings";
import { getSettings, saveSettings } from "@/lib/security/email-safety/service";

export const dynamic = "force-dynamic";

// SHIELD: email safety — the organization's settings for the Outlook add-in's
// checks (every project and environment inherits them).
// GET  needs organisation.read; answers the settings and whether the caller
//      may change them.
// PUT  needs collector.manage, checked against the organization role. Every
//      field optional; an unknown field, a wrong type, or a domain or OAuth
//      client id that is not one is a 400 naming it, before anything is
//      written. Audited, saying which opt-ins that send anything out were
//      turned on or off.

const MANAGE = "collector.manage";
const NO_STORE = { "Cache-Control": "private, no-store" };

async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
	try {
		return { ok: true, body: await request.json() };
	} catch {
		return { ok: false };
	}
}

async function GETHandler(request: Request) {
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return Response.json({ err: getMessage().NO_ORGANISATION_SELECTED }, { status: 403, headers: NO_STORE });
	const settings = await getSettings(principal.organisationId);
	return Response.json({ settings, canManage: allows(principal.organisationPermissions ?? principal.permissions, MANAGE) }, { headers: NO_STORE });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const parsed = await readJson(request);
	if (!parsed.ok) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId || !principal.userId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403, headers: NO_STORE });
	const before = await getSettings(principal.organisationId);
	const next = parseEmailSafetySettings(parsed.body, before);
	if (!next.ok) return Response.json({ err: m.ESS_INVALID(next.field), field: next.field }, { status: 400, headers: NO_STORE });
	const saved = await saveSettings(principal.organisationId, principal.userId, next.settings);
	await recordAuditEvent({
		action: "email_safety.settings.update",
		targetType: "email_safety_settings",
		targetId: principal.organisationId,
		metadata: {
			turnedOn: turnedOn(before, saved).join(",") || "none",
			turnedOff: turnedOn(saved, before).join(",") || "none",
			aiAssist: saved.aiAssist,
			linkExpansion: saved.linkExpansion,
			domainAgeLookups: saved.domainAgeLookups,
			storeDetails: saved.storeDetails,
			protectedDomains: saved.protectedDomains.length,
			approvedOauthApps: saved.approvedOauthAppIds.length,
			// SHIELD: email connectors — the quarantine and body opt-ins, and how many sender domains are blocked.
			quarantineAllowed: saved.quarantineAllowed,
			storeBodies: saved.storeBodies,
			blockedSenderDomains: saved.blockedSenderDomains.length,
		},
	}).catch(() => undefined);
	return Response.json({ settings: saved, canManage: true }, { headers: NO_STORE });
}

export const GET = withRouteAccess("organisation.read", GETHandler, { organisationWide: true });
export const PUT = withAudit(withRouteAccess(MANAGE, PUTHandler, { organisationWide: true }));
