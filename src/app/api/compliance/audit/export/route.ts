import { withAccessLog } from "@/lib/audit/route";
import { parseWindow } from "@/lib/platform/collector/queries";
import { auditReaderScope, buildAuditCsv, parseAuditFilters } from "@/lib/platform/compliance/audit-log";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// POST /api/compliance/audit/export
//
// Every audit record the filters match, as CSV. Owners and admins only, and
// the export is itself recorded.

async function POSTHandler(request: Request) {
	// SHIELD: auditor access — an Auditor's export is narrowed to their environment.
	const scope = await auditReaderScope("compliance.audit.export");
	const organisationId = scope?.organisationId;
	if (!organisationId) {
		return Response.json({ err: "Only organization owners and admins can export the audit log." }, { status: 403 });
	}
	let body: unknown = {};
	try {
		body = await request.json();
	} catch {
		// Defaults apply.
	}
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		const csv = await buildAuditCsv(organisationId, window, parseAuditFilters(body), scope?.environmentId);
		const day = (d: Date) => d.toISOString().slice(0, 10);
		return new Response(csv, {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="shield360-audit-log_${day(window.start)}_${day(window.end)}.csv"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (err) {
		consoleLog(`Audit log export failed: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: "The audit log could not be exported." }, { status: 500 });
	}
}

export const POST = withAccessLog("compliance.audit-log.export", POSTHandler, (body) => ({
	metadata: parseAuditFilters(body) as Record<string, unknown>,
}));
