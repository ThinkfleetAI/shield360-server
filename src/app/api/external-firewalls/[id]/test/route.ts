import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { callerOrganisation, fail, FIREWALL_MANAGE, idParam, json } from "@/lib/platform/external-firewalls/routes";
import { testFirewall } from "@/lib/platform/external-firewalls/service";
import { getFirewall } from "@/lib/platform/external-firewalls/store";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/external-firewalls/<id>/test — reads the firewall with the
// stored credentials (nothing is written) and records the outcome.

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const caller = await callerOrganisation(request);
	if (caller instanceof Response) return caller;
	const id = await idParam(context as { params?: unknown });
	if (!id) return fail(m.EXTFW_INVALID_ID, 400);
	const row = await getFirewall(caller.organisationId, id);
	if (!row) return fail(m.EXTFW_NOT_FOUND, 404);
	const result = await testFirewall(row);
	await recordAuditEvent({
		action: "external_firewall.test",
		targetType: "external_firewall",
		targetId: row.id,
		metadata: { provider: row.provider, ok: result.ok, code: result.ok ? undefined : result.code },
	}).catch(() => undefined);
	return json(result);
}

export const POST = withAudit(withRouteAccess(FIREWALL_MANAGE, POSTHandler, { organisationWide: true }));
