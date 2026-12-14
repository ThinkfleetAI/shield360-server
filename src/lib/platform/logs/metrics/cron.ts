import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: log-based metrics — the scheduled run, registered like every other
// scheduled job: it posts to a cron-only route on the running server, and the
// scheduler runs it on one worker. Every minute by default;
// LOG_METRICS_SCHEDULE changes it.

export const LOG_METRICS_CRON_ID = "shield360-log-metrics";
export const LOG_METRICS_CRON_ROUTE = "/api/log-metrics/cron";
const DEFAULT_SCHEDULE = "* * * * *";

export async function restoreLogMetricsCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: LOG_METRICS_CRON_ID,
			cronSchedule: process.env.LOG_METRICS_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: LOG_METRICS_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/log-metrics/tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/log-metrics/run.log"),
		});
	} catch (e) {
		console.error("Failed to install log metrics cron:", e);
	}
}
