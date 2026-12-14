import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: durable ingest — the spool drainer, registered like the other
// in-app jobs: every minute it posts to a cron-only route on the running
// server, which writes kept telemetry batches into ClickHouse (spool.ts).
// INGEST_SPOOL_SCHEDULE changes it.

export const INGEST_SPOOL_CRON_ID = "shield360-ingest-spool";
export const INGEST_SPOOL_ROUTE = "/api/ingest-spool/cron";
const DEFAULT_SCHEDULE = "* * * * *";

export async function restoreIngestSpoolCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: INGEST_SPOOL_CRON_ID,
			cronSchedule: process.env.INGEST_SPOOL_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: INGEST_SPOOL_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/ingest/spool.js"),
			cronLogPath: path.join(process.cwd(), "logs/ingest/spool.log"),
		});
	} catch (e) {
		console.error("Failed to install the ingest spool drainer cron:", e);
	}
}
