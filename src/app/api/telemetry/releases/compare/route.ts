import getMessage from "@/constants/messages";
// A session request carries no config of its own: resolve the caller's current one (failing closed).
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { withRouteAccess } from "@/lib/access/route-access";
import { compareRelease } from "@/lib/platform/releases/read";
import { DEFAULT_MIN_CALLS, DEFAULT_THRESHOLD_PERCENT, comparisonHoursParam, intParam, nameParam } from "@/lib/platform/releases/route-params";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: release tracking — the regression report.
//
// GET /api/telemetry/releases/compare?app=&release=[&baseline=][&hours=][&threshold=][&minCalls=]
//
// Compares a release with the one before it (or the baseline named) over
// windows of the same length: cost and tokens per call, p50/p95 latency,
// error rate, evaluation score, guard and injection rates, feedback score.
// Cost is the SDK's list-price figure: an estimate, never billed spend.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [authErr, tenantId] = await resolveCollectorTenant(request);
	if (authErr || !tenantId) return Response.json({ err: authErr || m.UNAUTHORIZED_USER }, { status: 401 });
	const q = new URL(request.url).searchParams;
	const app = nameParam(q.get("app"));
	const release = nameParam(q.get("release"));
	const baseline = nameParam(q.get("baseline"));
	if (!app) return Response.json({ err: m.RELEASES_INVALID_APP }, { status: 400 });
	if (!release || baseline === null) return Response.json({ err: m.RELEASES_INVALID_RELEASE }, { status: 400 });
	const hours = comparisonHoursParam(q.get("hours"));
	const thresholdPercent = intParam(q.get("threshold"), 1, 10_000, DEFAULT_THRESHOLD_PERCENT);
	const minCalls = intParam(q.get("minCalls"), 1, 10_000_000, DEFAULT_MIN_CALLS);
	if (hours === null || thresholdPercent === null || minCalls === null) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	try {
		const comparison = await compareRelease(tenantId, app, release, { hours, thresholdPercent, minCalls, ...(baseline ? { baseline } : {}) });
		if (!comparison) return Response.json({ err: m.RELEASES_NOT_FOUND }, { status: 404 });
		return Response.json({ comparison, thresholdPercent, minCalls });
	} catch (err) {
		consoleLog(`Release comparison could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.RELEASES_UNAVAILABLE }, { status: 503 });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
