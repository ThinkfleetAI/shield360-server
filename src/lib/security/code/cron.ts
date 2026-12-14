import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: code security — the daily dependency match, registered like every
// other scheduled job: it posts to a cron-only route on the running server,
// and a lease keeps it to one worker. Daily by default (OSV's data changes
// through the day, but a finding a day late is the trade for one run);
// CODE_SECURITY_MATCH_SCHEDULE changes it.

export const CODE_SECURITY_CRON_ID = "shield360-code-security-match";
export const CODE_SECURITY_CRON_ROUTE = "/api/code-security/cron";
const DEFAULT_SCHEDULE = "41 3 * * *";

export async function restoreCodeSecurityCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CODE_SECURITY_CRON_ID,
			cronSchedule: process.env.CODE_SECURITY_MATCH_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: CODE_SECURITY_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/code-security/match.js"),
			cronLogPath: path.join(process.cwd(), "logs/code-security/match.log"),
		});
	} catch (e) {
		console.error("Failed to install the code security match cron:", e);
	}
}
