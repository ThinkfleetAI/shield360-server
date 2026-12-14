import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: hosted fair use — the hourly telemetry count, registered like the
// plans job: a cron entry posts to the cron-only route on the running server.
// Hosted SaaS only. FAIR_USE_METER_SCHEDULE changes when it runs.

const JOB = {
	cronId: "shield360-fair-use-meter",
	schedule: () => process.env.FAIR_USE_METER_SCHEDULE || "23 * * * *",
	script: "scripts/billing/fair-use.js",
	log: "logs/billing/fair-use.log",
};

export async function restoreFairUseCron(apiURL: string) {
	const { usesBase316 } = await import("@/lib/base316/config");
	if (!usesBase316()) return false;
	await new Cron().updateCrontab({
		cronId: JOB.cronId,
		cronSchedule: JOB.schedule(),
		cronEnvVars: { API_URL: apiURL, CRON_ID: JOB.cronId },
		cronScriptPath: path.join(process.cwd(), JOB.script),
		cronLogPath: path.join(process.cwd(), JOB.log),
	});
	return true;
}
