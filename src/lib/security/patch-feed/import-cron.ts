import path from "path";
import Cron from "@/helpers/server/cron";
import { knownCveImportEnabled } from "./import-run";

// SHIELD: virtual patching — the daily public advisory import for Known CVEs
// (import-run.ts), installed at startup only when SHIELD360_KNOWN_CVE_IMPORT
// is on (otherwise any old entry is removed). Same arrangement as the other
// scheduled jobs: a cron entry runs scripts/patch-feed/import.js, which posts
// to the cron-only route; the server decides everything. Daily by default;
// KNOWN_CVE_IMPORT_SCHEDULE changes it.

export const KNOWN_CVE_IMPORT_CRON_ID = "shield360-known-cve-import";
export const KNOWN_CVE_IMPORT_ROUTE = "/api/security/virtual-patching/import";
const DEFAULT_SCHEDULE = "23 4 * * *";

export async function restoreKnownCveImportCron(apiURL: string) {
	if (!knownCveImportEnabled()) {
		try {
			await new Cron().deleteCronJob(KNOWN_CVE_IMPORT_CRON_ID);
		} catch {
			// best-effort; there may be nothing to remove
		}
		return;
	}
	try {
		await new Cron().updateCrontab({
			cronId: KNOWN_CVE_IMPORT_CRON_ID,
			cronSchedule: process.env.KNOWN_CVE_IMPORT_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: KNOWN_CVE_IMPORT_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/patch-feed/import.js"),
			cronLogPath: path.join(process.cwd(), "logs/patch-feed/import.log"),
		});
	} catch (e) {
		console.error("Failed to install the Known CVEs advisory import cron:", e);
	}
}
