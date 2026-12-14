import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { NO_STORE, canManageVendors, readTenant, vendorError } from "@/lib/platform/governance/vendors/route";
import { approveStandardDraft, discardStandardDraft, inForce, listStandards, organisationOf, saveStandardDraft } from "@/lib/platform/governance/vendors/store";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: third-party vendor oversight — the vendor procurement standard of
// the caller's organisation (the organisation of their current environment).
//
// GET  /api/governance/vendors/standard
//      Every version, the open draft, and the standard in force (the default
//      baseline while none is approved).
// PUT  /api/governance/vendors/standard { requirements, materialOnly, … }
//      Saves the draft, starting one from the latest version when there is none.
// POST /api/governance/vendors/standard { action: "approve" | "discard" }
//      Approves the draft (never by the person who last changed it) from its
//      effective date, or discards it.
//
// Changes need the permission to maintain the inventory and are audited with
// the version, the status and the names of the fields changed.

const ACTIONS = ["approve", "discard"] as const;
type Action = (typeof ACTIONS)[number];

async function organisationOrDenied(databaseConfigId: string): Promise<[Response, null] | [null, string]> {
	const organisationId = await organisationOf(databaseConfigId);
	if (!organisationId) return [Response.json({ err: getMessage().VENDORS_STANDARD_NO_ORGANISATION }, { status: 404, headers: NO_STORE }), null];
	return [null, organisationId];
}

async function GETHandler(request: Request) {
	const [denied, tenantId] = await readTenant(request);
	if (denied) return denied;
	try {
		const [refused, organisationId] = await organisationOrDenied(tenantId);
		if (refused) return refused;
		const versions = await listStandards(organisationId);
		return Response.json(
			{ data: { versions, draft: versions.find((s) => s.status === "draft") ?? null, inForce: inForce(versions, new Date()), canManage: await canManageVendors(request) } },
			{ headers: NO_STORE }
		);
	} catch (err) {
		return vendorError(err, "Vendor procurement standard could not be read");
	}
}

async function PUTHandler(request: Request) {
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refused, organisationId] = await organisationOrDenied(session.databaseConfigId);
		if (refused) return refused;
		const { standard, changed, created } = await saveStandardDraft(organisationId, session.userId, parsed.data);
		await recordAuditEvent({
			action: created ? "vendor_standard.draft" : "vendor_standard.update",
			category: "change",
			targetType: "vendor_procurement_standard",
			targetId: standard.id,
			metadata: { tenantId: session.databaseConfigId, version: standard.version, status: standard.status, changed: changed.join(","), requirements: standard.requirements.join(",") },
		});
		return Response.json({ data: standard }, { status: created ? 201 : 200, headers: NO_STORE });
	} catch (err) {
		return vendorError(err, "Vendor procurement standard could not be saved");
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const action = (parsed.data as { action?: unknown } | null)?.action;
	if (!ACTIONS.includes(action as Action)) return Response.json({ err: m.VENDORS_STANDARD_INVALID_ACTION }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refused, organisationId] = await organisationOrDenied(session.databaseConfigId);
		if (refused) return refused;
		const standard = action === "approve" ? await approveStandardDraft(organisationId, session.userId) : await discardStandardDraft(organisationId);
		await recordAuditEvent({
			action: `vendor_standard.${action}`,
			category: "change",
			targetType: "vendor_procurement_standard",
			targetId: standard.id,
			metadata: { tenantId: session.databaseConfigId, version: standard.version, effectiveDate: standard.effectiveDate ?? "", requirements: standard.requirements.join(",") },
		});
		return Response.json({ data: standard }, { headers: NO_STORE });
	} catch (err) {
		return vendorError(err, "Vendor procurement standard could not be changed");
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
export const PUT = withAudit(withRouteAccess("inventory.manage", PUTHandler, { requireDbConfig: true }));
export const POST = withAudit(withRouteAccess("inventory.manage", POSTHandler, { requireDbConfig: true }));
