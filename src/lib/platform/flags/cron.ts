import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: feature flags — the flags job, registered like every other scheduled
// job: it posts to a cron-only route on the running server, and the scheduler
// runs it on one worker. Every minute by default, so a scheduled rollout step
// lands within a minute of its time; FLAGS_SCHEDULE_CRON changes it.

export const FLAGS_CRON_ID = "shield360-flags-schedules";
export const FLAGS_CRON_ROUTE = "/api/flags/cron";
const DEFAULT_SCHEDULE = "* * * * *";

export async function restoreFlagsCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: FLAGS_CRON_ID,
			cronSchedule: process.env.FLAGS_SCHEDULE_CRON || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: FLAGS_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/flags/tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/flags/schedules.log"),
		});
	} catch (e) {
		console.error("Failed to install flags cron:", e);
	}
}
