import path from "path";
import Cron from "@/helpers/server/cron";

// SHIELD: the AI spend & risk report's monthly email, registered like every
// other scheduled job (see lib/budgets/cron.ts): it posts to a cron-only route
// on the running server, and the scheduler runs it on exactly one worker.
// Hourly; each run sends only the schedules whose month is due and not yet
// sent (schedule.ts), so most runs send nothing.

export const AI_SPEND_RISK_CRON_ID = "shield360-ai-spend-risk-report";
export const AI_SPEND_RISK_CRON_ROUTE = "/api/reports/ai-spend-risk/cron";
const DEFAULT_SCHEDULE = "43 * * * *";

export async function restoreAiSpendRiskReportCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: AI_SPEND_RISK_CRON_ID,
			cronSchedule: process.env.AI_SPEND_RISK_REPORT_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: AI_SPEND_RISK_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/reports/ai-spend-risk.js"),
			cronLogPath: path.join(process.cwd(), "logs/reports/ai-spend-risk.log"),
		});
	} catch (e) {
		console.error("Failed to install AI spend & risk report cron:", e);
	}
}
