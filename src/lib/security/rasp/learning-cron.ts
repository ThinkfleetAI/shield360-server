import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: RASP learning mode — the scheduled run, registered like every other
// scheduled job: it posts to a cron-only route on the running server, and the
// scheduler runs it on one worker. Daily by default (suggestions rest on days
// of reports, so more often adds nothing); RASP_LEARNING_SCHEDULE changes it.

export const RASP_LEARNING_CRON_ID = "shield360-rasp-learning";
export const RASP_LEARNING_ROUTE = "/api/app-security/rasp/learning/cron";
const DEFAULT_SCHEDULE = "23 4 * * *";

export async function restoreRaspLearningCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: RASP_LEARNING_CRON_ID,
			cronSchedule: process.env.RASP_LEARNING_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: RASP_LEARNING_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/rasp/learning.js"),
			cronLogPath: path.join(process.cwd(), "logs/rasp/learning.log"),
		});
	} catch (e) {
		console.error("Failed to install RASP learning cron:", e);
	}
}
