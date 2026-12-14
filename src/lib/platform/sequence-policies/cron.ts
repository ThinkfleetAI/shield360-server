import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: the sequence-policy scan, registered like every other scheduled job:
// it posts to a cron-only route on the running server, and the scheduler runs
// it on exactly one worker. Every ten minutes by default; each run reads the
// last SEQUENCE_SCAN_LOOKBACK_MINUTES (15), so runs overlap and none is missed.

const CRON_ID = "shield360-sequence-scan";

export async function restoreSequenceScanCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.SEQUENCE_SCAN_SCHEDULE || "*/10 * * * *",
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/sequence-policies/tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/sequence-policies/scan.log"),
		});
	} catch (e) {
		console.error("Failed to install sequence policy scan cron:", e);
	}
}
