import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: behavior profiles — the scheduled learning run, registered like the
// RASP learning job (learning-cron.ts): it posts to a cron-only route on the
// running server. Hourly by default (a learning window ends at any hour, and
// each run only reads Postgres); RASP_BEHAVIOR_SCHEDULE changes it.

export const RASP_BEHAVIOR_CRON_ID = "shield360-rasp-behavior";
export const RASP_BEHAVIOR_ROUTE = "/api/app-security/rasp/behavior-profile/cron";
const DEFAULT_SCHEDULE = "41 * * * *";

export async function restoreRaspBehaviorCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: RASP_BEHAVIOR_CRON_ID,
			cronSchedule: process.env.RASP_BEHAVIOR_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: RASP_BEHAVIOR_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/rasp/behavior.js"),
			cronLogPath: path.join(process.cwd(), "logs/rasp/behavior.log"),
		});
	} catch (e) {
		console.error("Failed to install RASP behavior learning cron:", e);
	}
}
