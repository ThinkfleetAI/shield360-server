import path from "path";
import Cron from "@/helpers/server/cron";

// The legal hold job. Every hour it copies what each active hold covers since
// its last run, well inside the shortest retention of any source (30 days).

const CRON_ID = "shield360-legal-holds";
const DEFAULT_SCHEDULE = "17 * * * *";

export async function restoreLegalHoldCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.LEGAL_HOLD_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/compliance/legal-holds.js"),
			cronLogPath: path.join(process.cwd(), "logs/compliance/legal-holds.log"),
		});
	} catch (e) {
		console.error("Failed to install legal hold cron:", e);
	}
}
