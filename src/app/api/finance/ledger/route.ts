import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { financeLedger } from "@/lib/platform/finance/ledger";
import { timeZoneOf } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/finance/ledger — AI spend for a window with the working
// behind it (lib/platform/finance/ledger.ts). The tenant is the caller's own
// database config, never one named in the body.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await financeLedger(context.tenantId!, window, timeZoneOf(context.body)) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
