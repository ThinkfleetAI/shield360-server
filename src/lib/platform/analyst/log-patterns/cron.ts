import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: AI Defense — the log pattern miner's job: every five minutes by
// default (AI_LOG_PATTERNS_SCHEDULE changes it), posting to a cron-only route
// on the running server, which scans a few due environments per tick.

export const LOG_PATTERNS_CRON_ID = "shield360-ai-log-patterns";
export const LOG_PATTERNS_CRON_ROUTE = "/api/analyst/log-patterns/cron";
const DEFAULT_SCHEDULE = "*/5 * * * *";

export async function restoreLogPatternsCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: LOG_PATTERNS_CRON_ID,
			cronSchedule: process.env.AI_LOG_PATTERNS_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: LOG_PATTERNS_CRON_ID, CRON_ROUTE: LOG_PATTERNS_CRON_ROUTE },
			cronScriptPath: path.join(process.cwd(), "scripts/analyst/defense.js"),
			cronLogPath: path.join(process.cwd(), "logs/analyst/log-patterns.log"),
		});
	} catch (e) {
		console.error("Failed to install log patterns cron:", e);
	}
}
