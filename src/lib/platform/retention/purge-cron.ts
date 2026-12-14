import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: data retention — the job that runs queued retention purges,
// registered like every other scheduled job: it posts to a cron-only route
// on the running server. Every 15 minutes by default.

export const RETENTION_PURGE_CRON_ID = "shield360-retention-purge";
export const RETENTION_PURGE_CRON_ROUTE = "/api/data-retention/purge/cron";
const DEFAULT_SCHEDULE = "*/15 * * * *";

export async function restoreRetentionPurgeCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: RETENTION_PURGE_CRON_ID,
			cronSchedule: process.env.RETENTION_PURGE_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: RETENTION_PURGE_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/retention/purge-tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/retention/purge.log"),
		});
	} catch (e) {
		console.error("Failed to install the retention purge cron:", e);
	}
}
