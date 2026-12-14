import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: usage reporting — the hourly tick that sends a self-hosted
// install's daily usage report when one is due (lib/usage/reporting.ts).
// Registered like every other scheduled job (see lib/usage/cron.ts): it posts
// to a cron-only route, and the scheduler runs it on exactly one worker.
// Hourly so a failed report is retried with backoff rather than a day later;
// the reporter itself decides whether anything is due.

export const USAGE_REPORT_CRON_ID = "shield360-usage-reporting";
export const USAGE_REPORT_CRON_ROUTE = "/api/usage/report/cron";
const DEFAULT_SCHEDULE = "23 * * * *";

export async function restoreUsageReportCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: USAGE_REPORT_CRON_ID,
			cronSchedule: process.env.USAGE_REPORTING_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: USAGE_REPORT_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/usage/report-tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/usage/reporting.log"),
		});
	} catch (e) {
		console.error("Failed to install usage reporting cron:", e);
	}
}
