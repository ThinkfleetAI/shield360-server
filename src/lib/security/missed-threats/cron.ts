import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: AI Defense — the missed-threat detectors' job: every fifteen minutes
// by default (AI_MISSED_THREATS_SCHEDULE), each tick scanning the few
// environments whose last scan is about an hour old.

export const MISSED_THREATS_CRON_ID = "shield360-ai-missed-threats";
export const MISSED_THREATS_CRON_ROUTE = "/api/analyst/missed-threats/cron";
const DEFAULT_SCHEDULE = "7,22,37,52 * * * *";

export async function restoreMissedThreatsCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: MISSED_THREATS_CRON_ID,
			cronSchedule: process.env.AI_MISSED_THREATS_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: MISSED_THREATS_CRON_ID, CRON_ROUTE: MISSED_THREATS_CRON_ROUTE },
			cronScriptPath: path.join(process.cwd(), "scripts/analyst/defense.js"),
			cronLogPath: path.join(process.cwd(), "logs/analyst/missed-threats.log"),
		});
	} catch (e) {
		console.error("Failed to install missed-threats cron:", e);
	}
}
