import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { assessVendor, factsOf } from "@/lib/platform/governance/vendors/assess";
import { NO_STORE, canManageVendors, readTenant, vendorError } from "@/lib/platform/governance/vendors/route";
import { deleteVendor, findingsOf, getVendor, standardForConfig, updateVendor } from "@/lib/platform/governance/vendors/store";
import { isVendorId } from "@/lib/platform/governance/vendors/types";
import { assetNames } from "@/lib/platform/governance/inventory/asset-names";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: third-party vendor oversight — one vendor.
//
// GET    /api/governance/vendors/:id         the record, judged against the standard in force, with
//                                            its AI systems by name and its findings' statuses
// PATCH  /api/governance/vendors/:id { … }  changes its fields
// DELETE /api/governance/vendors/:id         removes the record (a vendor the inventory saw stays listed, unrecorded)
//
// Reads need the inventory view; changes need the permission to maintain the
// inventory, and are audited with the record's id, key and the names of the
// fields changed, never their values. An id from another environment finds
// nothing (404).

type Ctx = { params: { id: string } | Promise<{ id: string }> };
const idOf = async (context: Ctx) => (await context.params)?.id;

async function GETHandler(request: Request, context: Ctx) {
	const m = getMessage();
	const id = await idOf(context);
	if (!isVendorId(id)) return Response.json({ err: m.VENDORS_INVALID_ID }, { status: 400 });
	const [denied, tenantId] = await readTenant(request);
	if (denied) return denied;
	try {
		const vendor = await getVendor(tenantId, id);
		if (!vendor) return Response.json({ err: m.VENDORS_NOT_FOUND }, { status: 404, headers: NO_STORE });
		const now = new Date();
		const standard = await standardForConfig(tenantId, now);
		const [names, findings, canManage] = await Promise.all([assetNames(tenantId, vendor.assetKeys), findingsOf(tenantId, vendor.findingIds), canManageVendors(request)]);
		return Response.json({ data: { vendor, assessment: assessVendor(factsOf(vendor), standard, now), standard, assetNames: names, findings, canManage } }, { headers: NO_STORE });
	} catch (err) {
		return vendorError(err, "Vendor could not be read");
	}
}

async function PATCHHandler(request: Request, context: Ctx) {
	const m = getMessage();
	const id = await idOf(context);
	if (!isVendorId(id)) return Response.json({ err: m.VENDORS_INVALID_ID }, { status: 400 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const { vendor, changed } = await updateVendor(session.databaseConfigId, id, session.userId, parsed.data);
		if (changed.length) {
			await recordAuditEvent({
				action: "vendor.update",
				category: "change",
				targetType: "ai_vendor",
				targetId: vendor.id,
				metadata: { tenantId: session.databaseConfigId, vendorId: vendor.id, vendorKey: vendor.vendorKey, changed: changed.join(","), status: vendor.status, riskRating: vendor.riskRating ?? "" },
			});
		}
		return Response.json({ data: { vendor, changed } }, { headers: NO_STORE });
	} catch (err) {
		return vendorError(err, "Vendor could not be saved");
	}
}

async function DELETEHandler(_request: Request, context: Ctx) {
	const m = getMessage();
	const id = await idOf(context);
	if (!isVendorId(id)) return Response.json({ err: m.VENDORS_INVALID_ID }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const vendor = await deleteVendor(session.databaseConfigId, id);
		await recordAuditEvent({
			action: "vendor.delete",
			category: "change",
			targetType: "ai_vendor",
			targetId: vendor.id,
			metadata: { tenantId: session.databaseConfigId, vendorId: vendor.id, vendorKey: vendor.vendorKey, origin: vendor.origin },
		});
		return Response.json({ data: { id: vendor.id } }, { headers: NO_STORE });
	} catch (err) {
		return vendorError(err, "Vendor could not be removed");
	}
}

export const GET = withResolvedParams(withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withAudit(withRouteAccess("inventory.manage", PATCHHandler, { requireDbConfig: true })));
export const DELETE = withResolvedParams(withAudit(withRouteAccess("inventory.manage", DELETEHandler, { requireDbConfig: true })));
