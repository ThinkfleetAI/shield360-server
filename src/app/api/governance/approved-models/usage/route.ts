import { withAccessLog, reportScope } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { getApprovedModelsPolicy, unapprovedUse } from "@/lib/platform/governance/approved-models";

export const dynamic = "force-dynamic";

// POST /api/governance/approved-models/usage — AI use the machines reported
// in the window that is outside the approved list. It names people and
// machines, so it is recorded as data access.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		// The tenant is the caller's own database config, so its policy is read by the same id.
		const policy = await getApprovedModelsPolicy(context.tenantId!);
		return Response.json({ data: await unapprovedUse(context.tenantId!, window, policy) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"governance.approved-models.usage.read",
	withRouteAccess("collector.read", POSTHandler, { requireDbConfig: true }),
	reportScope
);
