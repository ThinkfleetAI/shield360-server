import { Cron as Croner } from "croner";
import { consoleLog } from "@/utils/log";

// SHIELD: response rules — the evaluation cadence: every 30 seconds in each
// process that runs scheduled jobs (SHIELD360_ROLE all or worker). Each
// environment is claimed before it is read (engine.ts), so several workers
// are safe. RESPONSE_RULES_SCHEDULE (cron with seconds) changes it; "off"
// turns it off.

export const DEFAULT_RESPONSE_SCHEDULE = "*/30 * * * * *";

export function responseSchedule(env: Record<string, string | undefined> = process.env): string | null {
	const raw = (env.RESPONSE_RULES_SCHEDULE || "").trim();
	if (["off", "false", "0", "none"].includes(raw.toLowerCase())) return null;
	if (!raw) return DEFAULT_RESPONSE_SCHEDULE;
	try {
		new Croner(raw, { paused: true }).stop();
		return raw;
	} catch {
		consoleLog(`RESPONSE_RULES_SCHEDULE is not a valid schedule; using ${DEFAULT_RESPONSE_SCHEDULE}.`);
		return DEFAULT_RESPONSE_SCHEDULE;
	}
}

let timer: Croner | null = null;

export function startResponseRules(env: Record<string, string | undefined> = process.env): boolean {
	if (timer) return true;
	const schedule = responseSchedule(env);
	if (!schedule) {
		consoleLog("Response rules are off (RESPONSE_RULES_SCHEDULE).");
		return false;
	}
	timer = new Croner(schedule, { protect: true, timezone: "UTC" }, async () => {
		try {
			const { runResponseRules } = await import("@/lib/platform/response-rules/engine");
			const summary = await runResponseRules();
			if (summary.stoppedEarly) consoleLog(`Response rules: run stopped at its time budget after ${summary.environments} environments.`);
		} catch (err) {
			consoleLog(`Response rules failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	});
	return true;
}

/** For tests. */
export function stopResponseRules() {
	timer?.stop();
	timer = null;
}
