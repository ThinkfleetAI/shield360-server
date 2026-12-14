import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: marketplace metering — the hourly report of Edge marketplace usage
// (POST /api/edge/metering/cron, lib/platform/edge/marketplace-metering.ts),
// registered like every other scheduled job (see lib/usage/cron.ts): it posts
// to the cron-only route on the running server, and the scheduler runs it on
// exactly one worker. A few minutes past each hour, so the hour before is
// closed. EDGE_METERING_SCHEDULE changes it ("off": not installed). The route
// reports nothing outside the hosted edition and is safe to run twice.

export const EDGE_METERING_CRON_ID = "shield360-edge-metering";
export const EDGE_METERING_CRON_ROUTE = "/api/edge/metering/cron";
export const EDGE_METERING_DEFAULT_SCHEDULE = "7 * * * *";

export async function restoreEdgeMeteringCron(apiURL: string, env: Record<string, string | undefined> = process.env): Promise<boolean> {
	const schedule = (env.EDGE_METERING_SCHEDULE || EDGE_METERING_DEFAULT_SCHEDULE).trim();
	if (schedule === "off") return false;
	try {
		await new Cron().updateCrontab({
			cronId: EDGE_METERING_CRON_ID,
			cronSchedule: schedule,
			cronEnvVars: { API_URL: apiURL, CRON_ID: EDGE_METERING_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/edge/metering-tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/edge/metering.log"),
		});
		return true;
	} catch (e) {
		console.error("Failed to install the Edge metering cron:", e);
		return false;
	}
}
