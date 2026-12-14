import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: activity provenance integrity — signing checkpoints, registered like
// every other scheduled job: it posts to a cron-only route on the running
// server, and the scheduler runs it on exactly one worker. Every five minutes
// by default; a tenant with CHECKPOINT_EVERY unsigned records gets one at once.

const CRON_ID = "shield360-provenance-checkpoint";

export async function restoreProvenanceCheckpointCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.PROVENANCE_CHECKPOINT_SCHEDULE || "*/5 * * * *",
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/provenance/checkpoint.js"),
			cronLogPath: path.join(process.cwd(), "logs/provenance/checkpoint.log"),
		});
	} catch (e) {
		console.error("Failed to install provenance checkpoint cron:", e);
	}
}
