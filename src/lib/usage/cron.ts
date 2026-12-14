import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: usage metering — the daily usage job, registered like every other
// scheduled job (see lib/budgets/cron.ts): it posts to a cron-only route on
// the running server, and the scheduler runs it on exactly one worker. Daily
// by default, early in the UTC day, so the month before is final on the 1st.

export const USAGE_CRON_ID = "shield360-usage-metering";
export const USAGE_CRON_ROUTE = "/api/usage/cron";
const DEFAULT_SCHEDULE = "41 0 * * *";

export async function restoreUsageCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: USAGE_CRON_ID,
			cronSchedule: process.env.USAGE_METERING_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: USAGE_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/usage/tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/usage/metering.log"),
		});
	} catch (e) {
		console.error("Failed to install usage metering cron:", e);
	}
}
