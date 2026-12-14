import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { adoptionReport } from "@/lib/platform/adoption/read";
import { adoptionScope, AdoptionScopeError } from "@/lib/platform/adoption/scope";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { isValidTimeZone } from "@/lib/timezone";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/adoption/summary { timeLimit: { start, end }, tz? } —
// adoption and ROI for the window in the caller's database config: active
// people per AI app and department, seats used and unused with their cost
// from the ledger, use cases, and time saved as a labelled estimate with its
// assumptions and calculation trail. Counts only: nobody is named.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [rangeErr, window] = parseWindow(parsed.data);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	const tz = (parsed.data as { tz?: unknown }).tz;
	try {
		const scope = await adoptionScope(request);
		const data = await adoptionReport({ ...scope, window, zone: typeof tz === "string" && isValidTimeZone(tz) ? tz : "UTC" });
		return Response.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		if (err instanceof AdoptionScopeError) return Response.json({ err: err.message }, { status: err.status });
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
