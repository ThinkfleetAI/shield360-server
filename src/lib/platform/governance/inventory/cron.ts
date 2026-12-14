import path from "path";
import Cron from "@/helpers/server/cron";

// The AI inventory's new-asset scan, registered like every other scheduled
// job: it posts to a cron-only route on the running server, and the scheduler
// runs it on one worker. Hourly by default; AI_INVENTORY_SCAN_SCHEDULE changes it.

export const INVENTORY_SCAN_CRON_ID = "shield360-ai-inventory-scan";
export const INVENTORY_SCAN_ROUTE = "/api/governance/inventory/cron";
const DEFAULT_SCHEDULE = "41 * * * *";

export async function restoreInventoryScanCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: INVENTORY_SCAN_CRON_ID,
			cronSchedule: process.env.AI_INVENTORY_SCAN_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: INVENTORY_SCAN_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/governance/inventory-scan.js"),
			cronLogPath: path.join(process.cwd(), "logs/governance/inventory-scan.log"),
		});
	} catch (e) {
		console.error("Failed to install AI inventory scan cron:", e);
	}
}
