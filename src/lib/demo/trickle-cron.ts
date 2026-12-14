import path from "path";
import Cron from "@/helpers/server/cron";
import { demoEnabled } from "@/lib/demo/config";

// SHIELD: the public demo's live trickle.
//
// The nightly reset (scripts/demo/seed.js, the demo-reset CronJob) writes the
// demo's history once a day. Between resets nothing new would arrive, so the
// live views (traffic over the last few minutes, the fleet's "last seen", the
// activity feeds) would go quiet within minutes of the reset. Every minute
// (so the one-minute live window is never empty), while the demo is on, scripts/demo/trickle.js writes the minutes
// since its last run into the demo's own ClickHouse database, from the same
// generators the seed uses, and marks the machines that reported as seen.
//
// Registered like the other recurring jobs, so the scheduler runs it on one
// worker. With the demo off it is removed, and the script itself exits
// without writing when the demo is off or its ids are not the demo's.

export const DEMO_TRICKLE_CRON_ID = "shield360-demo-trickle";
export const DEMO_TRICKLE_DEFAULT_SCHEDULE = "* * * * *";

type Env = Record<string, string | undefined>;

/** Installs the trickle while the demo is on, removes it otherwise. True when installed. */
export async function restoreDemoTrickleCron(apiURL: string, env: Env = process.env, cron = new Cron()): Promise<boolean> {
	if (!demoEnabled(env)) {
		await cron.deleteCronJob(DEMO_TRICKLE_CRON_ID);
		return false;
	}
	await cron.updateCrontab({
		cronId: DEMO_TRICKLE_CRON_ID,
		cronSchedule: env.SHIELD360_DEMO_TRICKLE_SCHEDULE || DEMO_TRICKLE_DEFAULT_SCHEDULE,
		cronEnvVars: { API_URL: apiURL, CRON_ID: DEMO_TRICKLE_CRON_ID },
		cronScriptPath: path.join(process.cwd(), "scripts/demo/trickle.js"),
		cronLogPath: path.join(process.cwd(), "logs/demo/trickle.log"),
	});
	return true;
}
