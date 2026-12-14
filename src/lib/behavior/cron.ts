import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: behavior engine — the scheduled run, registered like every other
// scheduled job: it posts to a cron-only route on the running server, and the
// scheduler runs it on one worker. Every ten minutes (one bucket) by default;
// BEHAVIOR_ENGINE_SCHEDULE changes it. The run catches up at most an hour of
// buckets, so a slower schedule only delays findings.

export const BEHAVIOR_CRON_ID = "shield360-behavior-engine";
export const BEHAVIOR_CRON_ROUTE = "/api/behavior/cron";
const DEFAULT_SCHEDULE = "3-59/10 * * * *";

export async function restoreBehaviorCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: BEHAVIOR_CRON_ID,
			cronSchedule: process.env.BEHAVIOR_ENGINE_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: BEHAVIOR_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/behavior/tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/behavior/engine.log"),
		});
	} catch (e) {
		console.error("Failed to install behavior engine cron:", e);
	}
}
