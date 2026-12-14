import path from "path";
import Cron from "@/helpers/server/cron";

// The daily refresh of default model prices.
//
// Same arrangement as the chat health check: a cron entry runs a small
// script, which posts to the server, which reads the price list once and
// updates every opted-in tenant. Installed at startup so it survives
// deployments. Early morning UTC, when the list's own maintainers have
// usually finished the day's edits and traffic here is lightest.

const CRON_ID = "shield360-catalog-refresh";
const DEFAULT_SCHEDULE = "17 4 * * *";

export async function restoreCatalogRefreshCron(apiURL: string) {
	// SHIELD: SHIELD360_PRICE_CATALOG_REFRESH=off — no entry, so nothing runs.
	const { catalogRefreshDisabled } = await import("@/lib/platform/providers/refresh");
	if (catalogRefreshDisabled()) {
		try {
			await new Cron().deleteCronJob(CRON_ID);
		} catch {
			// best-effort; there may be nothing to remove
		}
		console.log("Model price catalog refresh is off (SHIELD360_PRICE_CATALOG_REFRESH); no cron installed");
		return;
	}
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.CATALOG_REFRESH_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/pricing/catalog-refresh.js"),
			cronLogPath: path.join(process.cwd(), "logs/pricing/catalog-refresh.log"),
		});
		console.log("Installed catalog refresh cron");
	} catch (e) {
		console.error("Failed to install catalog refresh cron:", e);
	}
}
