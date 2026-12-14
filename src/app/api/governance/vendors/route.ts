import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { filterVendorRows, summariseVendorRows } from "@/lib/platform/governance/vendors/assess";
import { readVendorOverview } from "@/lib/platform/governance/vendors/read";
import { NO_STORE, canManageVendors, readTenant, vendorError } from "@/lib/platform/governance/vendors/route";
import { createVendor, findingOptions } from "@/lib/platform/governance/vendors/store";
import { parseVendorFilters } from "@/lib/platform/governance/vendors/types";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: third-party vendor oversight.
//
// GET  /api/governance/vendors?status=&category=&asset=&unrecorded=1&q=&options=1
//      The environment's vendors: every record, and every vendor the AI
//      inventory saw that nothing is recorded about yet, each judged against
//      the organisation's procurement standard (or the default baseline). The
//      summary is of the whole list, whatever is filtered. With options=1 and
//      the permission to maintain the inventory, the AI systems a vendor may
//      supply or operate and the open findings it may link to.
// POST /api/governance/vendors { vendorKey?, name, category, … }
//      Records a vendor: one the inventory saw (by its vendorKey) or one added
//      by hand (keyed from its name). Audited with the record's id, key,
//      category and status, never its free text.
//
// The environment is the caller's own, resolved from their session or key.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const [denied, tenantId] = await readTenant(request);
	if (denied) return denied;
	try {
		const overview = await readVendorOverview(tenantId);
		const canManage = await canManageVendors(request);
		const rows = filterVendorRows(overview.rows, parseVendorFilters(params));
		const options = params.get("options") === "1" && canManage ? { systems: overview.systems, findings: await findingOptions(tenantId) } : null;
		return Response.json(
			{ data: { rows, summary: summariseVendorRows(overview.rows), standard: overview.standard, inventoryRead: overview.inventoryRead, canManage, options } },
			{ headers: NO_STORE }
		);
	} catch (err) {
		return vendorError(err, "Vendors could not be read");
	}
}

async function POSTHandler(request: Request) {
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const vendor = await createVendor(session.databaseConfigId, session.userId, parsed.data);
		await recordAuditEvent({
			action: "vendor.create",
			category: "change",
			targetType: "ai_vendor",
			targetId: vendor.id,
			metadata: { tenantId: session.databaseConfigId, vendorId: vendor.id, vendorKey: vendor.vendorKey, origin: vendor.origin, category: vendor.category, status: vendor.status, systems: vendor.assetKeys.length },
		});
		return Response.json({ data: vendor }, { status: 201, headers: NO_STORE });
	} catch (err) {
		return vendorError(err, "Vendor could not be recorded");
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
export const POST = withAudit(withRouteAccess("inventory.manage", POSTHandler, { requireDbConfig: true }));
