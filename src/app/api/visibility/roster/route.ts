import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { listRoster } from "@/lib/platform/collector/roster";
import { countEnrolledMachines } from "@/lib/platform/collector/enrollment";

export const dynamic = "force-dynamic";

// POST /api/visibility/roster { timeLimit, kind: "person" | "computer" } —
// everyone (or every computer) seen in the window, with what they did.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	const kind = (context.body as { kind?: unknown })?.kind === "computer" ? "computer" : "person";
	try {
		// SHIELD: computers also carry how many are enrolled, so the page can say "N of M reported".
		const [data, enrolled] = await Promise.all([
			listRoster(context.tenantId!, window, kind),
			kind === "computer" ? countEnrolledMachines(context.tenantId!).catch(() => null) : Promise.resolve(null),
		]);
		return Response.json(enrolled === null ? { data } : { data, enrolled });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
