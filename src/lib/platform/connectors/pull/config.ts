import path from "path";
import Cron from "@/helpers/server/cron";

// The scheduled-connector job. Every five minutes it asks the server to sync
// whichever connectors are due; each connector's own interval decides.

const CRON_ID = "shield360-connector-sync";
const DEFAULT_SCHEDULE = "*/5 * * * *";

export async function restoreConnectorSyncCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.CONNECTOR_SYNC_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/connectors/sync.js"),
			cronLogPath: path.join(process.cwd(), "logs/connectors/sync.log"),
		});
	} catch (e) {
		console.error("Failed to install connector sync cron:", e);
	}
}
