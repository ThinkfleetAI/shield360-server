import path from "path";
import Cron from "@/helpers/server/cron";

// The AI risk scan, registered like the inventory scan: it posts to a
// cron-only route on the running server, and the scheduler runs it on one
// worker. Hourly by default, a few minutes after the inventory scan;
// AI_RISK_SCAN_SCHEDULE changes it.

export const RISK_SCAN_CRON_ID = "shield360-ai-risk-scan";
export const RISK_SCAN_ROUTE = "/api/governance/risks/cron";
const DEFAULT_SCHEDULE = "47 * * * *";

export async function restoreRiskScanCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: RISK_SCAN_CRON_ID,
			cronSchedule: process.env.AI_RISK_SCAN_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: RISK_SCAN_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/governance/risk-scan.js"),
			cronLogPath: path.join(process.cwd(), "logs/governance/risk-scan.log"),
		});
	} catch (e) {
		console.error("Failed to install AI risk scan cron:", e);
	}
}
