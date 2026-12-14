import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { callerOrganisation, fail, FIREWALL_READ, idParam, json } from "@/lib/platform/external-firewalls/routes";
import { readRemoteRules } from "@/lib/platform/external-firewalls/service";
import { getFirewall } from "@/lib/platform/external-firewalls/store";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/external-firewalls/<id>/rules — every rule on the firewall
// as the provider reports it, Shield360's own marked `owned`. Read only.

async function GETHandler(request: Request, context: unknown) {
	const m = getMessage();
	const caller = await callerOrganisation(request);
	if (caller instanceof Response) return caller;
	const id = await idParam(context as { params?: unknown });
	if (!id) return fail(m.EXTFW_INVALID_ID, 400);
	const row = await getFirewall(caller.organisationId, id);
	if (!row) return fail(m.EXTFW_NOT_FOUND, 404);
	const result = await readRemoteRules(row);
	return result.ok ? json({ rules: result.rules }) : json({ err: m.EXTFW_READ_FAILED, code: result.code, detail: result.detail }, 502);
}

export const GET = withRouteAccess(FIREWALL_READ, GETHandler, { organisationWide: true });
