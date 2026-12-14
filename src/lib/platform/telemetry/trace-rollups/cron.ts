import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: long-range telemetry jobs, registered like every other scheduled job:
// each posts to a cron-only route on the running server, and the scheduler runs
// it on one worker.
//
//   rollup backfill   every five minutes: rebuild a few past days of the span
//                     rollups and trace index per database (backfill.ts).
//   query jobs        every minute: run queued background queries (query-jobs).

const JOBS = [
	{
		cronId: "shield360-trace-rollup-backfill",
		schedule: () => process.env.TRACE_ROLLUP_BACKFILL_SCHEDULE || "*/5 * * * *",
		script: "scripts/telemetry/rollups-backfill.js",
		log: "logs/telemetry/rollups-backfill.log",
	},
	{
		cronId: "shield360-telemetry-query-jobs",
		schedule: () => process.env.TELEMETRY_QUERY_JOBS_SCHEDULE || "* * * * *",
		script: "scripts/telemetry/query-jobs.js",
		log: "logs/telemetry/query-jobs.log",
	},
];

export async function restoreTelemetryLongRangeCron(apiURL: string) {
	for (const job of JOBS) {
		try {
			await new Cron().updateCrontab({
				cronId: job.cronId,
				cronSchedule: job.schedule(),
				cronEnvVars: { API_URL: apiURL, CRON_ID: job.cronId },
				cronScriptPath: path.join(process.cwd(), job.script),
				cronLogPath: path.join(process.cwd(), job.log),
			});
		} catch (e) {
			console.error(`Failed to install ${job.cronId} cron:`, e);
		}
	}
}
