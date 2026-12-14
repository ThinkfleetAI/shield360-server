import prisma from "@/lib/prisma";
import { nextRunAfter } from "@/lib/scheduler/schedule";

// The schedule, in PostgreSQL, shared by every pod.
//
// The container crontab this replaces was rebuilt by every pod at startup, so
// with N pods every job ran N times. Here the rows are the schedule, and a pod
// runs a job only after claiming it.

export type JobDefinition = {
	id: string;
	schedule: string;
	scriptPath: string;
	envVars?: Record<string, string>;
	logPath: string;
};

export type ClaimedJob = {
	id: string;
	schedule: string;
	scriptPath: string;
	envVars: Record<string, string>;
	logPath: string;
	nextRunAt: Date;
};

/**
 * Environment variables never persisted with a job.
 *
 * The old crontab wrote CRON_JOB_SECRET into every entry, because cron runs
 * with an empty environment. A database row is readable by more than the
 * scheduler, so the worker adds the secret from its own environment when it
 * starts a job instead.
 */
const NEVER_STORED = new Set(["CRON_JOB_SECRET"]);

function storable(env: Record<string, string> = {}): string {
	const kept: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (!NEVER_STORED.has(key)) kept[key] = String(value);
	}
	return JSON.stringify(kept);
}

/**
 * Creates or replaces a job.
 *
 * Changing a job's schedule resets when it next runs; saving it unchanged —
 * which every pod does at startup — leaves the next run alone, so a restart
 * does not postpone a job that was about to fire.
 */
export async function upsertJob(job: JobDefinition, now = new Date()): Promise<void> {
	const existing = await prisma.scheduledJob.findUnique({
		where: { id: job.id },
		select: { schedule: true, nextRunAt: true },
	});
	const nextRunAt =
		existing && existing.schedule === job.schedule
			? existing.nextRunAt
			: nextRunAfter(job.schedule, now);

	await prisma.scheduledJob.upsert({
		where: { id: job.id },
		create: {
			id: job.id,
			schedule: job.schedule,
			scriptPath: job.scriptPath,
			envVars: storable(job.envVars),
			logPath: job.logPath,
			nextRunAt,
		},
		update: {
			schedule: job.schedule,
			scriptPath: job.scriptPath,
			envVars: storable(job.envVars),
			logPath: job.logPath,
			nextRunAt,
		},
	});
}

export async function deleteJob(id: string): Promise<void> {
	await prisma.scheduledJob.deleteMany({ where: { id } });
}

type ClaimedRow = {
	id: string;
	schedule: string;
	script_path: string;
	env_vars: string;
	log_path: string;
	next_run_at: Date;
};

/**
 * Claims up to `limit` due jobs for this worker.
 *
 * One statement, so there is no gap between "is it due" and "it is mine" for
 * another pod to fall into. `FOR UPDATE SKIP LOCKED` makes concurrent workers
 * pass over rows another worker is mid-way through claiming instead of waiting
 * on them or claiming them twice.
 *
 * A claim is a lease: `locked_until` expires, so a worker that dies mid-job
 * does not hold the job forever — once the lease lapses the next worker to look
 * claims it again.
 */
export async function claimDueJobs(
	workerId: string,
	leaseMs: number,
	limit = 10
): Promise<ClaimedJob[]> {
	const rows = await prisma.$queryRaw<ClaimedRow[]>`
		UPDATE scheduled_job
		SET locked_by = ${workerId},
		    locked_until = now() + (${leaseMs} * interval '1 millisecond')
		WHERE id IN (
			SELECT id FROM scheduled_job
			WHERE next_run_at <= now()
			  AND (locked_until IS NULL OR locked_until < now())
			ORDER BY next_run_at
			LIMIT ${limit}
			FOR UPDATE SKIP LOCKED
		)
		RETURNING id, schedule, script_path, env_vars, log_path, next_run_at`;

	return rows.map((row) => ({
		id: row.id,
		schedule: row.schedule,
		scriptPath: row.script_path,
		envVars: safeJson(row.env_vars),
		logPath: row.log_path,
		nextRunAt: row.next_run_at,
	}));
}

function safeJson(text: string): Record<string, string> {
	try {
		const parsed = JSON.parse(text);
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

export type JobOutcome = "ok" | "failed" | "timeout";

/**
 * Records how a run went and schedules the next one.
 *
 * The next run is computed from now rather than from when this run was due, so
 * a worker that was down for a day fires each job once on recovery instead of
 * replaying every tick it missed. These jobs catch up to the present when they
 * run, so replaying would only repeat work.
 *
 * Guarded on `locked_by`: a worker whose lease lapsed and whose job was claimed
 * again by someone else must not overwrite that other worker's claim.
 */
export async function completeJob(
	job: ClaimedJob,
	workerId: string,
	outcome: JobOutcome,
	error?: string,
	now = new Date()
): Promise<boolean> {
	const { count } = await prisma.scheduledJob.updateMany({
		where: { id: job.id, lockedBy: workerId },
		data: {
			nextRunAt: nextRunAfter(job.schedule, now),
			lockedBy: null,
			lockedUntil: null,
			lastRunAt: now,
			lastStatus: outcome,
			lastError: error ? error.slice(0, 2000) : null,
		},
	});
	return count === 1;
}
