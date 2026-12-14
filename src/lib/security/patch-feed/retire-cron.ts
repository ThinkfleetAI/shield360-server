import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: virtual patching — the scheduled auto-retire of protections the
// Known CVEs screen switched on, registered like every other scheduled job:
// a cron entry runs scripts/patch-feed/retire.js, which posts to the cron-only
// route; the server decides everything. Every 6 hours by default (components
// report daily, so more often adds little); VIRTUAL_PATCH_RETIRE_SCHEDULE
// changes it.

export const VIRTUAL_PATCH_RETIRE_CRON_ID = "shield360-virtual-patch-retire";
export const VIRTUAL_PATCH_RETIRE_ROUTE = "/api/security/virtual-patching/retire";
const DEFAULT_SCHEDULE = "41 */6 * * *";

export async function restoreVirtualPatchRetireCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: VIRTUAL_PATCH_RETIRE_CRON_ID,
			cronSchedule: process.env.VIRTUAL_PATCH_RETIRE_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: VIRTUAL_PATCH_RETIRE_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/patch-feed/retire.js"),
			cronLogPath: path.join(process.cwd(), "logs/patch-feed/retire.log"),
		});
	} catch (e) {
		console.error("Failed to install virtual patch retire cron:", e);
	}
}
