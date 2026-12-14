import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { loadCoverage } from "@/lib/platform/collector/coverage-store";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: enforcement coverage.
//
// GET /api/visibility/coverage
//
// Which enforcement points report in for the caller's current environment:
// every enrolled computer, browser extension and AI proxy with its state
// (active, silent past its kind's threshold, never reported) and, for
// computers, the coding-agent hooks it last reported; and per person whether
// they have both a computer and a browser reporting. The environment is always
// the caller's own; nothing in the request chooses it.

async function GETHandler(request: Request) {
	const [err, tenantId] = await resolveCollectorTenant(request);
	if (err || !tenantId) {
		return Response.json({ err: err || getMessage().DATABASE_CONFIG_NOT_FOUND }, { status: err === "Unauthorized" ? 401 : 403 });
	}
	try {
		return Response.json({ data: await loadCoverage(tenantId) });
	} catch (error) {
		consoleLog(`Coverage read failed: ${error instanceof Error ? error.message : String(error)}`);
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("collector.read", GETHandler, { requireDbConfig: true });
