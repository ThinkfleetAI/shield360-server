import getMessage from "@/constants/messages";
import { Job } from "@/types/cron";
import { isValidSchedule } from "@/lib/scheduler/schedule";
import { deleteJob, upsertJob } from "@/lib/scheduler/store";

/**
 * Registers recurring jobs.
 *
 * This used to write the container's crontab, and every pod rebuilt that
 * crontab from the database at startup — so with N pods, every job ran N
 * times. Jobs are now rows in PostgreSQL, shared by every pod, and the
 * scheduler in lib/scheduler runs each one on exactly one worker.
 *
 * The interface is unchanged so the pricing, evaluation, agents and snapshot
 * code that registers jobs did not need to know. The methods became async,
 * because they now write to the database.
 */
export default class Cron {
	validateCronSchedule(schedule: string): void {
		if (!isValidSchedule(schedule)) {
			throw new Error(getMessage().CRON_RECURRING_TIME_INVALID);
		}
	}

	async updateCrontab(job: Job): Promise<void> {
		this.validateCronSchedule(job.cronSchedule);
		await upsertJob({
			id: job.cronId,
			schedule: job.cronSchedule,
			scriptPath: job.cronScriptPath,
			envVars: job.cronEnvVars,
			logPath: job.cronLogPath,
		});
	}

	async deleteCronJob(cronId: string): Promise<void> {
		await deleteJob(cronId);
	}
}
