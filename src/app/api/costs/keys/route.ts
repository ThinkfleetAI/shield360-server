import { withAccessLog, reportScope } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { attributeKeySpend } from "@/lib/platform/spend/attribution";

export const dynamic = "force-dynamic";

// POST /api/costs/keys — what each API key spent, and who and what used it.
// Reading it names people and machines, so it is recorded as data access.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await attributeKeySpend(context.tenantId!, window) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"costs.api-keys.read",
	withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true }),
	reportScope
);
