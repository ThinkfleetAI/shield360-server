import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: email connectors — the scheduled run (POST
// /api/security/email-connectors/cron, sync.ts), registered like every other
// scheduled job: it posts to the cron-only route on the running server, and
// the scheduler runs it on exactly one worker. Every minute, so a quarantine
// waits at most a minute when a notification was lost.
// EMAIL_CONNECTORS_SCHEDULE changes it ("off": not installed). Nothing is done
// while no organization has a connector.

export const EMAIL_CONNECTORS_CRON_ID = "shield360-email-connectors";
export const EMAIL_CONNECTORS_CRON_ROUTE = "/api/security/email-connectors/cron";
export const EMAIL_CONNECTORS_DEFAULT_SCHEDULE = "* * * * *";

export async function restoreEmailConnectorsCron(apiURL: string, env: Record<string, string | undefined> = process.env): Promise<boolean> {
	const schedule = (env.EMAIL_CONNECTORS_SCHEDULE || EMAIL_CONNECTORS_DEFAULT_SCHEDULE).trim();
	if (schedule === "off") return false;
	try {
		await new Cron().updateCrontab({
			cronId: EMAIL_CONNECTORS_CRON_ID,
			cronSchedule: schedule,
			cronEnvVars: { API_URL: apiURL, CRON_ID: EMAIL_CONNECTORS_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/email/connectors-tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/email/connectors.log"),
		});
		return true;
	} catch (e) {
		console.error("Failed to install the email connectors cron:", e);
		return false;
	}
}
