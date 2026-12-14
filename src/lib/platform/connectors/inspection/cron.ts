import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: the scheduled sensitive-data scan, registered like every other
// scheduled job: it posts to a cron-only route on the running server, and the
// scheduler runs it on exactly one worker. Every five minutes by default, each
// run reading the last INSPECTION_SCAN_LOOKBACK_MINUTES (10), so none is missed.
// INSPECTION_SCAN_SCHEDULE=off leaves it uninstalled.

const CRON_ID = "shield360-inspection-scan";

export async function restoreInspectionScanCron(apiURL: string) {
	const schedule = process.env.INSPECTION_SCAN_SCHEDULE || "*/5 * * * *";
	if (schedule === "off") return;
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: schedule,
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/inspection/tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/inspection/scan.log"),
		});
	} catch (e) {
		console.error("Failed to install inspection scan cron:", e);
	}
}
