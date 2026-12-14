import path from "path";
import Cron from "@/helpers/server/cron";

// The agent-tests tick. Every minute it asks the server to queue suites whose
// schedule is due and to start queued runs while there is room; a tick with
// nothing to do does nothing. Suite schedules are their own cron expressions,
// checked on each tick, so a new schedule needs no new job.

const CRON_ID = "shield360-agent-tests";
const DEFAULT_SCHEDULE = "* * * * *";

export async function restoreAgentTestsCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CRON_ID,
			cronSchedule: process.env.AGENT_TESTS_TICK_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/agent-tests/tick.js"),
			cronLogPath: path.join(process.cwd(), "logs/agent-tests/tick.log"),
		});
	} catch (e) {
		console.error("Failed to install agent tests cron:", e);
	}
}
