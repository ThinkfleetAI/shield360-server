import path from "path";
import Cron from "@/helpers/server/cron";

// The SIEM export job: every minute, every destination that is due sends
// what arrived since its cursor. The scheduler runs it on one worker at a
// time, and each destination is leased on top of that, so a slow run and the
// next one never send the same batch twice at once.

const CRON_ID = "shield360-siem-export";
const DEFAULT_SCHEDULE = "* * * * *";

export async function restoreSiemExportCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.SIEM_EXPORT_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/siem/export.js"),
			cronLogPath: path.join(process.cwd(), "logs/siem/export.log"),
		});
	} catch (e) {
		console.error("Failed to install SIEM export cron:", e instanceof Error ? e.message : e);
	}
}
