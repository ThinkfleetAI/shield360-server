import { hostname } from "os";
import { randomUUID } from "crypto";
import { consoleLog } from "@/utils/log";
import { runJob } from "@/lib/scheduler/runner";
import { claimDueJobs, completeJob } from "@/lib/scheduler/store";

// The loop that runs scheduled jobs.
//
// Any number of pods can run this at once. Each tick claims due jobs through a
// single conditional UPDATE, so each job runs on exactly one of them — which is
// what lets the platform run more than one pod at all.

/** What a pod does. */
export type Role = "web" | "worker" | "all";

/**
 * This pod's role, from SHIELD360_ROLE.
 *
 * `all` — serve the UI and run jobs — is the default, so a single container
 * behaves as it always did. A scaled deployment runs `web` pods behind the load
 * balancer and a separate `worker`.
 */
export function currentRole(env: NodeJS.ProcessEnv = process.env): Role {
	const role = (env.SHIELD360_ROLE || "all").toLowerCase();
	return role === "web" || role === "worker" ? role : "all";
}

export function runsJobs(role: Role = currentRole()): boolean {
	return role === "worker" || role === "all";
}

export type WorkerOptions = {
	/** How often to look for due jobs. */
	tickMs?: number;
	/** How long a claim lasts before another worker may take the job. */
	leaseMs?: number;
	/** How long a job may run. Kept below the lease so a job cannot run twice. */
	timeoutMs?: number;
};

const DEFAULTS = {
	tickMs: 30_000,
	leaseMs: 15 * 60_000,
	timeoutMs: 10 * 60_000,
};

let started = false;

/** Stable for the life of the process, and readable in `locked_by`. */
export const WORKER_ID = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

/** One pass: claim what is due, run it, record how it went. */
export async function tick(options: WorkerOptions = {}): Promise<number> {
	const { leaseMs, timeoutMs } = { ...DEFAULTS, ...options };
	if (timeoutMs >= leaseMs) {
		// Otherwise a slow job's lease lapses mid-run and a second worker starts
		// it again.
		throw new Error("A job's timeout must be shorter than its lease.");
	}

	const claimed = await claimDueJobs(WORKER_ID, leaseMs);
	for (const job of claimed) {
		const result = await runJob(job, timeoutMs);
		const recorded = await completeJob(job, WORKER_ID, result.outcome, result.error);
		if (!recorded) {
			consoleLog(
				`Scheduled job ${job.id} finished after its claim was taken by another worker.`
			);
		}
		if (result.outcome !== "ok") {
			consoleLog(`Scheduled job ${job.id} ${result.outcome}: ${result.error || ""}`);
		}
	}
	return claimed.length;
}

/**
 * Starts the loop, once per process.
 *
 * A failed tick is logged and the loop carries on: one bad job or a database
 * blip must not stop every other job in the deployment.
 */
export function startWorker(options: WorkerOptions = {}): void {
	if (started) return;
	started = true;
	const { tickMs } = { ...DEFAULTS, ...options };

	const loop = async () => {
		try {
			await tick(options);
		} catch (err) {
			consoleLog(
				`Scheduler tick failed: ${err instanceof Error ? err.message : String(err)}`
			);
		} finally {
			setTimeout(loop, tickMs).unref();
		}
	};
	// A short delay so a restart does not stampede the database the moment
	// every pod comes up together.
	setTimeout(loop, Math.floor(Math.random() * 5_000)).unref();
	consoleLog(`Scheduler started (${WORKER_ID}), checking every ${tickMs / 1000}s.`);
}
