import path from "path";
import Cron from "@/helpers/server/cron";

// The budgets job, registered like every other scheduled job (see
// lib/alerts/cron.ts): it posts to a cron-only route on the running server,
// and the scheduler runs it on exactly one worker. Hourly by default; every
// run measures each enabled budget, forecasts its period end and raises the
// alerts it crosses.

export const BUDGETS_CRON_ID = "shield360-budgets-evaluate";
export const BUDGETS_CRON_ROUTE = "/api/budgets/cron";
const DEFAULT_SCHEDULE = "17 * * * *";

export async function restoreBudgetsCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: BUDGETS_CRON_ID,
			cronSchedule: process.env.BUDGETS_EVALUATE_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: BUDGETS_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/budgets/tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/budgets/evaluate.log"),
		});
	} catch (e) {
		console.error("Failed to install budgets cron:", e);
	}
}
