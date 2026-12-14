import getMessage from "@/constants/messages";
// A session request carries no config of its own: resolve the caller's current one (failing closed).
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { withRouteAccess } from "@/lib/access/route-access";
import { listReleaseApps, listReleases } from "@/lib/platform/releases/read";
import { nameParam } from "@/lib/platform/releases/route-params";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: release tracking.
//
// GET /api/telemetry/releases             applications with AI calls in the
//                                         last 30 days, and how many releases each
// GET /api/telemetry/releases?app=<name>  that application's releases: first and
//                                         last seen, calls and errors
//
// The current environment's own telemetry (or an API key's), read-only.
// SHIELD: both read the release rollup (its own small table) for the hours it
// holds (lib/platform/releases/rollup-sql.ts); seven days of spans when it
// cannot answer. The response is the same either way.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [authErr, tenantId] = await resolveCollectorTenant(request);
	if (authErr || !tenantId) return Response.json({ err: authErr || m.UNAUTHORIZED_USER }, { status: 401 });
	const app = nameParam(new URL(request.url).searchParams.get("app"));
	if (app === null) return Response.json({ err: m.RELEASES_INVALID_APP }, { status: 400 });
	try {
		if (!app) return Response.json({ apps: await listReleaseApps(tenantId) });
		return Response.json({ app, releases: await listReleases(tenantId, app) });
	} catch (err) {
		consoleLog(`Releases could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.RELEASES_UNAVAILABLE }, { status: 503 });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
