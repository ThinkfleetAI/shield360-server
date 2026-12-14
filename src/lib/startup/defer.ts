// SHIELD: start-up work that must not hold the first request.
//
// Next.js awaits instrumentation's register() before it hands any request to
// a route, and requests that arrive meanwhile wait in a queue. Everything
// register() awaited — the tenancy audit, ClickHouse migrations for every
// tenant, two dozen cron installers — therefore ran in front of the probes:
// on a busy node the startup probe saw "connection refused" and then timeouts
// while /login sat in that queue (prod, 2026-10-01 to 10-03).
//
// None of that work is needed to answer a request: reads already treat a
// missing ClickHouse table as "nothing yet", job registration is idempotent,
// and the deploy's migrate Job has normally brought every schema up to date
// before the pod starts. So it runs after register() returns, once the server
// has had a moment to become ready, and it runs in the background.

const DEFAULT_DELAY_MS = 15_000;

/** How long to wait before start-up work; SHIELD360_STARTUP_DEFER_MS overrides. */
export function startupDelayMs(env: Record<string, string | undefined> = process.env): number {
	const raw = env.SHIELD360_STARTUP_DEFER_MS;
	if (raw === undefined || raw.trim() === "") return DEFAULT_DELAY_MS;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? Math.min(value, 10 * 60_000) : DEFAULT_DELAY_MS;
}

/**
 * Runs `work` after `delayMs` without blocking the caller. Failures are
 * logged, never thrown: a start-up task that fails must not take the server
 * down with an unhandled rejection.
 */
export function deferStartupWork(
	work: () => Promise<void>,
	delayMs: number = startupDelayMs(),
	log: (message: string, error?: unknown) => void = (message, error) =>
		error === undefined ? console.log(message) : console.error(message, error)
): void {
	const timer = setTimeout(() => {
		work().catch((error) => log("❌ Deferred start-up work failed:", error));
	}, delayMs);
	// Do not keep a process alive that is otherwise shutting down.
	if (typeof timer === "object" && timer && "unref" in timer) timer.unref();
	log(`⏳ Start-up jobs and migrations deferred ${Math.round(delayMs / 1000)}s so the server answers first.`);
}

/**
 * Whether this process should run schema migrations on start.
 *
 * SHIELD360_RUN_MIGRATIONS=false turns them off for pods whose deploy runs a
 * dedicated migrate step (deploy/k8s/shared/migrate-job.yaml). The migrate
 * role always runs them: it exists for nothing else.
 */
export function runsStartupMigrations(env: Record<string, string | undefined> = process.env): boolean {
	if (env.SHIELD360_MIGRATE_ONLY === "true") return true;
	return (env.SHIELD360_RUN_MIGRATIONS || "").toLowerCase() !== "false";
}
