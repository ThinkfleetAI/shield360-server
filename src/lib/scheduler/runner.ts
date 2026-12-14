import { spawn } from "child_process";
import { createWriteStream, existsSync, mkdirSync } from "fs";
import path from "path";
import type { ClaimedJob, JobOutcome } from "@/lib/scheduler/store";

// Running one job.
//
// The job scripts are unchanged from the crontab days — the same files, the
// same environment variables — so a job does exactly what it did before. What
// changes is who starts it: one claimed worker, instead of every pod's crond.

export type RunResult = { outcome: JobOutcome; error?: string };

/**
 * The environment a job runs with.
 *
 * `API_URL` is where a job calls back into the platform. On a single container
 * that is itself, and the stored value is right; on a dedicated worker it is
 * not, because a worker serves no HTTP. `SHIELD360_INTERNAL_API_URL` names the
 * web service in that case and takes precedence.
 */
export function jobEnvironment(
	job: ClaimedJob,
	base: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
	return {
		...base,
		...job.envVars,
		CRON_ID: job.id,
		...(base.SHIELD360_INTERNAL_API_URL
			? { API_URL: base.SHIELD360_INTERNAL_API_URL }
			: {}),
		// Added here rather than stored with the job; see store.ts.
		...(base.CRON_JOB_SECRET ? { CRON_JOB_SECRET: base.CRON_JOB_SECRET } : {}),
	};
}

/**
 * Runs a job's script to completion, appending its output to the job's log.
 *
 * Bounded by `timeoutMs`, which should be shorter than the claim's lease: a job
 * that outlives its lease can be claimed again by another worker and run twice.
 */
export function runJob(job: ClaimedJob, timeoutMs: number): Promise<RunResult> {
	return new Promise((resolve) => {
		const logDir = path.dirname(job.logPath);
		if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true });
		const log = createWriteStream(job.logPath, { flags: "a" });
		log.write(`\n--- ${new Date().toISOString()} ${job.id}\n`);

		// The interpreter running the platform, rather than whatever `node`
		// happens to be on PATH — the same reasoning the crontab writer had.
		const child = spawn(process.execPath, [job.scriptPath], {
			env: jobEnvironment(job),
			stdio: ["ignore", "pipe", "pipe"],
		});
		child.stdout.pipe(log, { end: false });
		child.stderr.pipe(log, { end: false });

		let settled = false;
		const finish = (result: RunResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			log.end(`--- ${result.outcome}${result.error ? `: ${result.error}` : ""}\n`);
			resolve(result);
		};

		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish({ outcome: "timeout", error: `exceeded ${timeoutMs}ms` });
		}, timeoutMs);

		child.on("error", (err) => finish({ outcome: "failed", error: err.message }));
		child.on("exit", (code, signal) => {
			if (code === 0) finish({ outcome: "ok" });
			else
				finish({
					outcome: "failed",
					error: signal ? `killed by ${signal}` : `exited with ${code}`,
				});
		});
	});
}
