import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { filterVendorRows } from "@/lib/platform/governance/vendors/assess";
import { EXPORT_FORMATS, exportFileName, vendorsCsv, vendorsJson, type ExportFormat } from "@/lib/platform/governance/vendors/export";
import { readVendorOverview } from "@/lib/platform/governance/vendors/read";
import { readTenant, vendorError } from "@/lib/platform/governance/vendors/route";
import { VENDOR_LIMITS, parseVendorFilters } from "@/lib/platform/governance/vendors/types";

export const dynamic = "force-dynamic";

// SHIELD: third-party vendor oversight — export.
//
// GET /api/governance/vendors/export?format=csv|json&(the list filters)
//
// The environment's vendors the filters match: CSV one row per vendor, JSON
// each vendor's oversight summary with the standard it was judged against.
// Needs the inventory view, as the inventory's own export does; recorded in
// the audit log with the format, the filters and the number of vendors.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const format = (params.get("format") || "csv") as ExportFormat;
	if (!EXPORT_FORMATS.includes(format)) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const [denied, tenantId] = await readTenant(request);
	if (denied) return denied;
	try {
		const now = new Date();
		const filters = parseVendorFilters(params);
		const overview = await readVendorOverview(tenantId, now);
		const rows = filterVendorRows(overview.rows, filters).slice(0, VENDOR_LIMITS.exportRows);
		await recordAuditEvent({
			action: "vendor.export",
			category: "access",
			targetType: "ai_vendor",
			targetId: tenantId,
			metadata: { tenantId, format, vendors: rows.length, status: filters.status ?? "", category: filters.category ?? "", unrecorded: !!filters.unrecorded },
		});
		return new Response(format === "csv" ? vendorsCsv(rows) : vendorsJson(rows, overview.standard, filters, now), {
			headers: {
				"Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
				"Content-Disposition": `attachment; filename="${exportFileName(format, now)}"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (err) {
		return vendorError(err, "Vendors could not be exported");
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
