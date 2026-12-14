import { withAccessLog, reportScope } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { keyHygiene } from "@/lib/platform/spend/key-hygiene";

export const dynamic = "force-dynamic";

// POST /api/costs/keys/hygiene — AI vendor keys that should probably not
// still be live: stale, never used, unowned, or owned by someone who left.
// It names owners, so it is recorded as data access. It does not depend on
// the page's time range: a key's age is measured from today.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	try {
		return Response.json({ data: await keyHygiene(context.tenantId!) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"costs.api-keys.hygiene.read",
	withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true }),
	reportScope
);
