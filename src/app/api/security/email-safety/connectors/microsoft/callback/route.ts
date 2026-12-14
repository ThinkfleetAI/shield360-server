import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { responseCaller } from "@/lib/platform/response-rules/http";
import { finishConsent } from "@/lib/security/email-safety/connectors/connect";
import { publicOrigin } from "@/lib/sso/settings";

export const dynamic = "force-dynamic";

// SHIELD: email connectors — GET, where Microsoft sends the administrator
// back after admin consent (?admin_consent=True&tenant=…&state=… or
// ?error=…). A signed-in session with collector.manage in the organization
// that started it; the state must be the one in flight for that
// organization's Microsoft connector (only its keyed hash was stored),
// single use and at most 15 minutes old. Redirects to Settings → Email
// safety with a result code; the tenant id is never taken from anywhere else.

async function GETHandler(request: Request) {
	const url = new URL(request.url);
	const back = (result: string) => new Response(null, { status: 303, headers: { Location: `${publicOrigin() || url.origin}/settings/email-safety?connector=${encodeURIComponent(result)}`, "Cache-Control": "no-store" } });
	const [denied, caller] = await responseCaller(request);
	if (denied) return back("invalid");
	const result = await finishConsent(
		{ organisationId: caller.organisationId, userId: caller.userId },
		{ state: url.searchParams.get("state"), tenant: url.searchParams.get("tenant"), adminConsent: url.searchParams.get("admin_consent"), error: url.searchParams.get("error") }
	);
	await recordAuditEvent({ action: "email_safety.connector.consent", targetType: "email_connector", targetId: caller.organisationId, metadata: { provider: "microsoft", result } }).catch(() => undefined);
	return back(result);
}

export const GET = withRouteAccess("collector.manage", GETHandler, { organisationWide: true });
