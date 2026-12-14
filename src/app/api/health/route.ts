import { checkHealth, wantsReadiness } from "@/lib/health/check";

// SHIELD: the probe endpoint for Kubernetes, the ALB and docker compose.
//
//   GET /api/health          liveness: the process answers; touches nothing
//   GET /api/health?ready=1  readiness: also one bounded PostgreSQL ping
//
// Unauthenticated by design (probes carry no credentials), so it says nothing
// beyond the status word. The middleware passes it straight through: no
// session lookup, no rate limit, no redirect. See src/lib/health/check.ts.

export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
	const result = await checkHealth({ ready: wantsReadiness(request.url) });
	return Response.json(
		{ status: result.status },
		{ status: result.httpStatus, headers: HEADERS }
	);
}
