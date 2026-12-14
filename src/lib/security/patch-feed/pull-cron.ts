import path from "path";
import Cron from "@/helpers/server/cron";
import { patchFeedPullEnabled } from "./pull";

// SHIELD: virtual patching — the scheduled pull of the CVE protection feed,
// installed at startup only when SHIELD360_PATCH_FEED_URL and
// SHIELD360_PATCH_FEED_PUBLIC_KEY are both set (otherwise any old entry is
// removed). Same arrangement as the price catalog refresh: a cron entry runs
// scripts/patch-feed/refresh.js, which posts to the server.

const CRON_ID = "shield360-patch-feed-refresh";
const DEFAULT_SCHEDULE = "*/15 * * * *";

export async function restorePatchFeedCron(apiURL: string) {
	if (!patchFeedPullEnabled()) {
		try {
			await new Cron().deleteCronJob(CRON_ID);
		} catch {
			// best-effort; there may be nothing to remove
		}
		return;
	}
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.PATCH_FEED_REFRESH_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/patch-feed/refresh.js"),
			cronLogPath: path.join(process.cwd(), "logs/patch-feed/refresh.log"),
		});
		console.log("Installed patch feed refresh cron");
	} catch (e) {
		console.error("Failed to install patch feed refresh cron:", e);
	}
}
