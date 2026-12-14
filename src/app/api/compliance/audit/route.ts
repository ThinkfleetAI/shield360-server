import { withAccessLog } from "@/lib/audit/route";
import { parseWindow } from "@/lib/platform/collector/queries";
import { auditReaderScope, getAuditReport, parseAuditFilters } from "@/lib/platform/compliance/audit-log";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// POST /api/compliance/audit
//
// The audit log for the caller's current organisation. Owners and admins only.
// Reading it is itself recorded.

async function POSTHandler(request: Request) {
	// SHIELD: auditor access — an Auditor's read is narrowed to their environment.
	const scope = await auditReaderScope();
	const organisationId = scope?.organisationId;
	if (!organisationId) {
		return Response.json({ err: "Only organization owners and admins can read the audit log." }, { status: 403 });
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
		return Response.json({ data: await getAuditReport(organisationId, window, parseAuditFilters(body), scope?.environmentId) });
	} catch (err) {
		consoleLog(`Audit log read failed: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: "The audit log could not be read." }, { status: 500 });
	}
}

export const POST = withAccessLog("compliance.audit-log.read", POSTHandler, (body) => ({
	metadata: parseAuditFilters(body) as Record<string, unknown>,
}));
