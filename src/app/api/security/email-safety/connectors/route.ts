import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { getSettings } from "@/lib/security/email-safety/service";
import { connect, connectorOffer, parseConnect } from "@/lib/security/email-safety/connectors/connect";
import { connectorsOf, toView } from "@/lib/security/email-safety/connectors/store";
import type { EmailConnectorsOverview } from "@/lib/security/email-safety/connectors/types";

export const dynamic = "force-dynamic";

// SHIELD: email connectors — Settings → Email safety → Connectors.
// GET  organisation.read: the organization's Microsoft 365 and Google
//      Workspace connectors (status, health codes, mode, mailbox count —
//      never a credential), what this deployment offers, and the exact
//      permissions each provider is asked for.
// POST collector.manage, organization-wide: connect. Microsoft with
//      Shield360's app answers the admin-consent link; with the
//      organization's own app registration (or Google) it connects and
//      checks access at once. Malformed JSON or a field that is not one is a
//      400 naming it. Secrets are sealed before they are stored and never
//      returned or audited.

const MANAGE = "collector.manage";

async function GETHandler(request: Request) {
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return Response.json({ err: getMessage().NO_ORGANISATION_SELECTED }, { status: 403, headers: NO_STORE });
	const [rows, settings] = await Promise.all([connectorsOf(principal.organisationId), getSettings(principal.organisationId)]);
	const body: EmailConnectorsOverview = {
		connectors: rows.map(toView),
		canManage: allows(principal.organisationPermissions ?? principal.permissions, MANAGE),
		quarantineAllowed: settings.quarantineAllowed,
		...connectorOffer(),
	};
	return Response.json(body, { headers: NO_STORE });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await readJson(request);
	if (!parsed.ok) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const input = parseConnect(parsed.body);
	if (!input.ok) return Response.json({ err: m.ECN_INVALID(input.field), field: input.field }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const outcome = await connect({ organisationId: caller.organisationId, userId: caller.userId, databaseConfigId: caller.env.databaseConfigId }, input.input);
	if (!outcome.ok) return Response.json({ err: m.ECN_REFUSED[outcome.refusal], code: outcome.refusal }, { status: outcome.refusal === "quarantine_not_allowed" ? 403 : 409, headers: NO_STORE });
	await recordAuditEvent({
		action: "email_safety.connector.connect",
		targetType: "email_connector",
		targetId: outcome.connector.id,
		metadata: { provider: outcome.connector.provider, mode: outcome.connector.mode, credentials: outcome.connector.credentials, consentPending: !!outcome.consentUrl },
	}).catch(() => undefined);
	return Response.json(outcome, { status: 201, headers: NO_STORE });
}

export const GET = withRouteAccess("organisation.read", GETHandler, { organisationWide: true });
export const POST = withAudit(withRouteAccess(MANAGE, POSTHandler, { organisationWide: true }));
