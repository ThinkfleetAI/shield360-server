import path from "path";
import Cron from "@/helpers/server/cron";

// The alerts jobs, registered like every other scheduled job (see
// lib/offboarding/cron.ts): each posts to a cron-only route on the running
// server, and the scheduler runs each on exactly one worker.
//
//   evaluate   every 5 minutes: read the rules that are due, raise and resolve
//              alerts, then send what is queued.
//   deliver    every minute: send queued notifications and retry failures.
//   retention  daily: delete closed alerts past ALERTS_RETENTION_DAYS (and,
//              with them, gateway approval summaries, OAuth tokens and data
//              gateway access records past their own horizons).

export const ALERT_JOBS = [
	{
		cronId: "shield360-alerts-evaluate",
		schedule: () => process.env.ALERTS_EVALUATE_SCHEDULE || "*/5 * * * *",
		route: "/api/alerting/cron/evaluate",
		log: "logs/alerts/evaluate.log",
	},
	{
		cronId: "shield360-alerts-deliver",
		schedule: () => process.env.ALERTS_DELIVER_SCHEDULE || "* * * * *",
		route: "/api/alerting/cron/deliver",
		log: "logs/alerts/deliver.log",
	},
	{
		cronId: "shield360-alerts-retention",
		schedule: () => process.env.ALERTS_RETENTION_SCHEDULE || "23 4 * * *",
		route: "/api/alerting/cron/retention",
		log: "logs/alerts/retention.log",
	},
];

export async function restoreAlertsCron(apiURL: string) {
	for (const job of ALERT_JOBS) {
		try {
			await new Cron().updateCrontab({
				cronId: job.cronId,
				cronSchedule: job.schedule(),
				cronEnvVars: { API_URL: apiURL, CRON_ID: job.cronId, ALERTS_ROUTE: job.route },
				cronScriptPath: path.join(process.cwd(), "scripts/alerts/tick.js"),
				cronLogPath: path.join(process.cwd(), job.log),
			});
		} catch (e) {
			console.error(`Failed to install ${job.cronId} cron:`, e);
		}
	}
}
