import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: "Secured by Shield360" badge — the evaluation of every enabled
// badge, registered like the detection scan: a cron entry posts to the
// cron-only route on the running server, and the scheduler runs it on one
// worker. Every 15 minutes by default; APP_BADGE_SCHEDULE changes it. A badge
// whose evaluation is over an hour old stops verifying, so a stopped job
// takes badges down rather than leaving them up.

export const APP_BADGE_CRON_ID = "shield360-app-badges";
export const APP_BADGE_ROUTE = "/api/app-badges/cron";
const DEFAULT_SCHEDULE = "*/15 * * * *";

export async function restoreAppBadgeCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: APP_BADGE_CRON_ID,
			cronSchedule: process.env.APP_BADGE_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: APP_BADGE_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/security/badge-evaluate.js"),
			cronLogPath: path.join(process.cwd(), "logs/security/badge-evaluate.log"),
		});
	} catch (e) {
		console.error("Failed to install badge evaluation cron:", e);
	}
}
