import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { callerOrganisation, fail, FIREWALL_MANAGE, idParam, json, readJson } from "@/lib/platform/external-firewalls/routes";
import { syncFirewall } from "@/lib/platform/external-firewalls/service";
import { getFirewall } from "@/lib/platform/external-firewalls/store";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/external-firewalls/<id>/sync { apply } — the plan (what
// Shield360 would add and remove; only its own entries), or, with apply:
// true, the plan written and each entry's outcome recorded.

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const caller = await callerOrganisation(request);
	if (caller instanceof Response) return caller;
	const id = await idParam(context as { params?: unknown });
	if (!id) return fail(m.EXTFW_INVALID_ID, 400);
	const parsed = await readJson(request);
	if (!parsed.ok) return parsed.response;
	const body = parsed.body as { apply?: unknown } | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || (body.apply !== undefined && typeof body.apply !== "boolean")) return fail(m.MALFORMED_INPUTS, 400);
	const row = await getFirewall(caller.organisationId, id);
	if (!row) return fail(m.EXTFW_NOT_FOUND, 404);
	const apply = body.apply === true;
	const report = await syncFirewall(row, { apply });
	if (apply) {
		await recordAuditEvent({
			action: "external_firewall.sync",
			targetType: "external_firewall",
			targetId: row.id,
			metadata: { provider: row.provider, ok: report.ok, added: report.add.length, removed: report.remove.length, failed: report.failed.length },
		}).catch(() => undefined);
	}
	if (report.locked) return json({ ...report, err: m.EXTFW_SYNC_LOCKED }, 409);
	return json(report);
}

export const POST = withAudit(withRouteAccess(FIREWALL_MANAGE, POSTHandler, { organisationWide: true }));
