import path from "path";
import Cron from "@/helpers/server/cron";

// The scheduled repository walk. Every fifteen minutes it asks the server to
// walk whichever connected repositories are due; each is walked at most
// every six hours, so a tick with nothing due does nothing.

const CRON_ID = "shield360-ai-code-walk";
const DEFAULT_SCHEDULE = "*/15 * * * *";

export async function restoreAiCodeWalkCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.AI_CODE_WALK_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/ai-code/walk.js"),
			cronLogPath: path.join(process.cwd(), "logs/ai-code/walk.log"),
		});
	} catch (e) {
		console.error("Failed to install AI code walk cron:", e);
	}
}
