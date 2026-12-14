import path from "path";
import Cron from "@/helpers/server/cron";

// The daily plans job, registered like the offboarding jobs: a cron entry
// posts to the cron-only route on the running server. Hosted SaaS only.

const JOB = {
	cronId: "shield360-plans-maintenance",
	schedule: () => process.env.PLANS_MAINTENANCE_SCHEDULE || "17 4 * * *",
	script: "scripts/billing/plans.js",
	log: "logs/billing/plans.log",
};

export async function restorePlansCron(apiURL: string) {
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
