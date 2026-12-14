import path from "path";

import Cron from "@/helpers/server/cron";

// The hourly check that Rex's model still answers.
//
// Same arrangement as the telemetry snapshot: a cron entry that runs a small
// script, which posts to the server, which does the work with the clients it
// already has. Installed at startup so it survives deployments.

const CRON_ID = "shield360-chat-health";
/** Hourly, off the top of the hour so it does not pile onto other jobs. */
const DEFAULT_SCHEDULE = "23 * * * *";

export async function restoreChatHealthCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.CHAT_HEALTH_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/chat-health/check.js"),
			cronLogPath: path.join(process.cwd(), "logs/chat-health/check.log"),
		});
		console.log("Installed chat health cron");
	} catch (e) {
		console.error("Failed to install chat health cron:", e);
	}
}
