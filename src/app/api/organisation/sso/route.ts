import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, identityCaller, saveSsoSettings, ssoView } from "@/lib/sso/admin";
import { changedSettings, getSsoSettings, parseSettingsInput } from "@/lib/sso/settings";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: Organisation → Security — SAML single sign-on, enforced SSO, the
// group-to-role mapping, verified domains and SCIM tokens, for the caller's
// current organisation only.
//
// GET /api/organisation/sso
// PUT /api/organisation/sso  { samlEnabled?, idpMetadataUrl?, idpMetadataXml?, emailAttribute?,
//                              nameAttribute?, groupsAttribute?, roleMap?, syncRolesOnLogin?,
//                              allowIdpInitiated?, enforceSso?, breakGlassUserId? }
//
// A change is audited with the names of the settings that changed, never the
// metadata or any value.

async function GETHandler(request: Request) {
	const c = await identityCaller(request, false);
	if ("denied" in c) return c.denied;
	return Response.json({ data: await ssoView(c.caller) }, { headers: NO_STORE });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const c = await identityCaller(request, true);
	if ("denied" in c) return c.denied;

	const input = parseSettingsInput(parsed.data, await getSsoSettings(c.caller.organisationId));
	if (!input.ok) return Response.json({ err: m.SSO_SETTINGS_INVALID(input.field) }, { status: 400 });
	const saved = await saveSsoSettings(c.caller, input.input);
	if (!saved.ok) return Response.json({ err: saved.err }, { status: saved.status });

	const changed = changedSettings(saved.before, saved.after);
	if (changed.length) {
		await recordAuditEvent({
			action: "organisation.sso.update",
			category: "change",
			targetType: "organisation_sso",
			targetId: c.caller.organisationId,
			metadata: {
				changed: changed.join(","),
				samlEnabled: saved.after.samlEnabled,
				enforceSso: saved.after.enforceSso,
				allowIdpInitiated: saved.after.allowIdpInitiated,
				mappings: saved.after.roleMap.length,
			},
		});
	}
	return Response.json({ data: { settings: saved.after, changed } }, { headers: NO_STORE });
}

export const GET = withRouteAccess("organisation.read", GETHandler, { organisationWide: true });
// SHIELD: Settings by subscription — setting SSO up needs the plan that includes it; reading
// what is set up does not.
export const PUT = withRouteAccess("organisation.members", PUTHandler, { organisationWide: true, feature: "single_sign_on" });
