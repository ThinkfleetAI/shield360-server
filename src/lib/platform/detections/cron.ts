import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: the detection scan, registered like the inventory and risk scans: it
// posts to a cron-only route on the running server, and the scheduler runs it
// on one worker. Every five minutes by default, since each rule keeps its own
// schedule and the scan only evaluates those that are due;
// DETECTION_SCAN_SCHEDULE changes it.

export const DETECTION_SCAN_CRON_ID = "shield360-detection-scan";
export const DETECTION_SCAN_ROUTE = "/api/rule-engine/detections/cron";
const DEFAULT_SCHEDULE = "*/5 * * * *";

export async function restoreDetectionScanCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: DETECTION_SCAN_CRON_ID,
			cronSchedule: process.env.DETECTION_SCAN_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: DETECTION_SCAN_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/governance/detection-scan.js"),
			cronLogPath: path.join(process.cwd(), "logs/governance/detection-scan.log"),
		});
	} catch (e) {
		console.error("Failed to install detection scan cron:", e);
	}
}
