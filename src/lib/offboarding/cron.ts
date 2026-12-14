import path from "path";
import Cron from "@/helpers/server/cron";

// The offboarding jobs, registered like every other scheduled job (see
// lib/platform/compliance/legal-holds-cron.ts): each posts to a cron-only
// route on the running server.
//
//   exports   every five minutes: build queued exports, expire old archives.
//   deletion  daily: delete organisations whose deletion date has passed,
//             unless a legal hold is active.

const JOBS = [
	{
		cronId: "shield360-data-exports",
		schedule: () => process.env.DATA_EXPORT_SCHEDULE || "*/5 * * * *",
		script: "scripts/offboarding/exports.js",
		log: "logs/offboarding/exports.log",
	},
	{
		cronId: "shield360-organisation-deletion",
		schedule: () => process.env.ORGANISATION_DELETION_SCHEDULE || "41 3 * * *",
		script: "scripts/offboarding/deletion.js",
		log: "logs/offboarding/deletion.log",
	},
];

export async function restoreOffboardingCron(apiURL: string) {
	for (const job of JOBS) {
		try {
			await new Cron().updateCrontab({
				cronId: job.cronId,
				cronSchedule: job.schedule(),
				cronEnvVars: { API_URL: apiURL, CRON_ID: job.cronId },
				cronScriptPath: path.join(process.cwd(), job.script),
				cronLogPath: path.join(process.cwd(), job.log),
			});
		} catch (e) {
			console.error(`Failed to install ${job.cronId} cron:`, e);
		}
	}
}
