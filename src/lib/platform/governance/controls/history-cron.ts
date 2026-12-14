import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: control status history — the daily snapshot, registered like the
// inventory and risk scans: it posts to a cron-only route on the running
// server, and the scheduler (UTC) runs it on one worker. Daily at 00:35 UTC by
// default, after the day has ended; CONTROL_HISTORY_SCHEDULE changes it.

export const CONTROL_HISTORY_CRON_ID = "shield360-control-history";
export const CONTROL_HISTORY_ROUTE = "/api/governance/controls/history/cron";
export const CONTROL_HISTORY_DEFAULT_SCHEDULE = "35 0 * * *";

export async function restoreControlHistoryCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CONTROL_HISTORY_CRON_ID,
			cronSchedule: process.env.CONTROL_HISTORY_SCHEDULE || CONTROL_HISTORY_DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: CONTROL_HISTORY_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/governance/control-history.js"),
			cronLogPath: path.join(process.cwd(), "logs/governance/control-history.log"),
		});
	} catch (e) {
		console.error("Failed to install control history cron:", e);
	}
}
