// SHIELD: what /api/health answers, kept out of the route file so it can be
// tested and so the route stays a thin wrapper.
//
// Two questions, answered differently:
//
//   liveness   "is this process able to answer HTTP at all?" No database, no
//              rendering, no I/O. A liveness probe that depends on the
//              database restarts every pod together whenever the database
//              blips, which turns a short outage into a long one.
//   readiness  "should the load balancer send this pod traffic?" One cheap
//              PostgreSQL round trip, bounded by a short timeout, so a pod
//              that cannot reach its database is taken out of the Service
//              instead of answering every request with an error.
//
// ClickHouse is deliberately not part of readiness. It holds telemetry, one
// database per project; pages already treat it being unreachable as "no data
// yet", and every pod shares it, so failing readiness on it would take every
// pod out at once and turn degraded pages into a 503 for the whole product.
//
// The body says only "ok", "ready" or "unavailable": no versions, hostnames,
// error messages or timings, since the endpoint is unauthenticated.

export type HealthStatus = "ok" | "ready" | "unavailable";
export type HealthResult = { httpStatus: 200 | 503; status: HealthStatus };

export const READINESS_TIMEOUT_MS = 2_000;

export type DatabasePing = () => Promise<unknown>;

async function defaultPing(): Promise<unknown> {
	// Loaded only on the readiness path, so liveness never touches Prisma.
	const { prisma } = await import("@/lib/prisma");
	return prisma.$queryRaw`SELECT 1`;
}

// One ping in flight at a time. A database that hangs would otherwise collect
// a new pending query (and a pooled connection) from every probe until it
// recovered.
let inFlight: Promise<boolean> | null = null;

function withTimeout(work: Promise<unknown>, timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(false), timeoutMs);
		// Never keep the process alive just for a health check.
		if (typeof timer === "object" && timer && "unref" in timer) timer.unref();
		work.then(
			() => {
				clearTimeout(timer);
				resolve(true);
			},
			() => {
				clearTimeout(timer);
				resolve(false);
			}
		);
	});
}

export async function databaseReachable(
	ping: DatabasePing = defaultPing,
	timeoutMs: number = READINESS_TIMEOUT_MS
): Promise<boolean> {
	if (!inFlight) {
		let work: Promise<unknown>;
		try {
			work = Promise.resolve(ping());
		} catch {
			work = Promise.reject(new Error("ping failed"));
		}
		inFlight = withTimeout(work, timeoutMs);
		// The slot frees once the ping settles; a probe that timed out frees it
		// on the timeout, so a hung query does not block the next probe forever.
		inFlight.finally(() => {
			inFlight = null;
		});
	}
	return inFlight;
}

export async function checkHealth(
	options: { ready: boolean; ping?: DatabasePing; timeoutMs?: number }
): Promise<HealthResult> {
	if (!options.ready) return { httpStatus: 200, status: "ok" };
	const reachable = await databaseReachable(options.ping, options.timeoutMs);
	return reachable
		? { httpStatus: 200, status: "ready" }
		: { httpStatus: 503, status: "unavailable" };
}

/** `?ready=1` (or `true`) asks for readiness; anything else is liveness. */
export function wantsReadiness(url: string): boolean {
	try {
		const value = new URL(url, "http://localhost").searchParams.get("ready");
		return value === "1" || value === "true";
	} catch {
		return false;
	}
}

/** For tests: forget a ping left in flight by an earlier case. */
export function resetHealthStateForTests(): void {
	inFlight = null;
}
