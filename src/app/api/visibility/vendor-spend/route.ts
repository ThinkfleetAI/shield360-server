import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { vendorSpend, vendorSpendForPerson } from "@/lib/platform/spend/read";

export const dynamic = "force-dynamic";

// POST /api/visibility/vendor-spend { timeLimit, userName? } — what AI vendors
// billed over the window (or, for one person, their seats and billed usage).

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	const userName = (context.body as { userName?: unknown })?.userName;
	try {
		const data =
			typeof userName === "string" && userName
				? await vendorSpendForPerson(context.tenantId!, userName.slice(0, 200), window)
				: await vendorSpend(context.tenantId!, window);
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
