import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { changedSettings, getAiAccountSettings, parseAiAccountSettings, saveAiAccountSettings } from "@/lib/platform/ai-accounts/settings";
import { allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";
import { entitled } from "@/lib/rbac/entitlements";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: AI account identity — the organisation's settings.
//
// GET  /api/visibility/ai-accounts/settings
// PUT  /api/visibility/ai-accounts/settings  { captureEmails?, storePersonalEmails?, anthropicOrgIds?, chatgptWorkspaceIds?, cursorTeamIds?, emailDomains? }
//
// Both check the organisation role alone. Storing personal emails in full is
// only useful with the audited reveal, so turning it on needs the plan that
// includes revealing sensitive values. Each change is audited with the names
// of the settings that changed, never their values.

const NO_STORE = { "Cache-Control": "no-store" };
const MANAGE = "ai_accounts.manage";

async function caller(request: Request) {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return { denied: Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 }) };
	if (!principal.organisationId) return { denied: Response.json({ err: m.AI_ACCOUNTS_NO_ORGANISATION }, { status: 403 }) };
	return { principal, organisationId: principal.organisationId };
}

async function GETHandler(request: Request) {
	const c = await caller(request);
	if (c.denied) return c.denied;
	const current = await getAiAccountSettings(c.organisationId);
	return Response.json(
		{
			data: {
				settings: current.settings,
				updatedAt: current.updatedAt ? current.updatedAt.toISOString() : null,
				canEdit: allowsOrganisationWide(c.principal, MANAGE),
			},
		},
		{ headers: NO_STORE }
	);
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const c = await caller(request);
	if (c.denied) return c.denied;

	const before = (await getAiAccountSettings(c.organisationId)).settings;
	const next = parseAiAccountSettings(parsed.data, before);
	if (!next.ok) return Response.json({ err: m.AI_ACCOUNTS_SETTINGS_INVALID(next.field) }, { status: 400 });
	if (next.settings.storePersonalEmails && !before.storePersonalEmails) {
		const notEntitled = await entitled("sensitive_value_reveal", request);
		if (notEntitled) return notEntitled;
	}
	const changed = changedSettings(before, next.settings);
	if (changed.length) {
		await saveAiAccountSettings(c.organisationId, next.settings, c.principal.kind === "user" ? c.principal.userId : null);
		await recordAuditEvent({
			action: "ai_accounts.settings.update",
			category: "change",
			targetType: "ai_account_settings",
			targetId: c.organisationId,
			metadata: {
				changed,
				captureEmails: next.settings.captureEmails,
				storePersonalEmails: next.settings.storePersonalEmails,
				approvedCounts: [
					next.settings.anthropicOrgIds.length,
					next.settings.chatgptWorkspaceIds.length,
					next.settings.cursorTeamIds.length,
					next.settings.emailDomains.length,
				].join("/"),
			},
		});
	}
	return Response.json({ data: { settings: next.settings, changed } }, { headers: NO_STORE });
}

export const GET = withRouteAccess("organisation.read", GETHandler, { organisationWide: true });
export const PUT = withRouteAccess("ai_accounts.manage", PUTHandler, { organisationWide: true });
