import { withRouteAccess } from "@/lib/access/route-access";
import { timeZoneOf } from "@/lib/timezone";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { auditReaderOrganisation } from "@/lib/platform/compliance/audit-log";
import { getComplianceOverview, overviewForAuditor } from "@/lib/platform/compliance/overview";
import { currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// POST /api/compliance/overview — the Compliance overview for the caller's
// tenant and window. The audit part is included only for owners and admins,
// as the audit log itself is.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		const organisationId = await auditReaderOrganisation().catch(() => null);
		const data = await getComplianceOverview(context.tenantId!, window, organisationId, timeZoneOf(context.body));
		// SHIELD: role views — an Auditor reads totals: nobody named, no coding agent activity.
		const principal = await currentPrincipal(request);
		return Response.json({ data: principal?.auditor ? overviewForAuditor(data) : data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("compliance.read", POSTHandler, { requireDbConfig: true });
