import path from "path";
import Cron from "@/helpers/server/cron";

// The AI analyst's job, registered like the risk scan: it posts to a
// cron-only route on the running server, and the scheduler runs it on one
// worker. Every two minutes by default, so an investigation is usually ready
// a few minutes after its alert; AI_ANALYST_SCHEDULE changes it.

export const ANALYST_CRON_ID = "shield360-ai-analyst";
export const ANALYST_CRON_ROUTE = "/api/analyst/cron";
const DEFAULT_SCHEDULE = "*/2 * * * *";

export async function restoreAnalystCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: ANALYST_CRON_ID,
			cronSchedule: process.env.AI_ANALYST_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: ANALYST_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/analyst/investigate.js"),
			cronLogPath: path.join(process.cwd(), "logs/analyst/investigate.log"),
		});
	} catch (e) {
		console.error("Failed to install AI analyst cron:", e);
	}
}
