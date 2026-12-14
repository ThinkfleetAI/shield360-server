import { Cron as Croner } from "croner";
import { consoleLog } from "@/utils/log";

// SHIELD: AI Defense — the backstop only. Checks run when events arrive
// (trigger.ts); this catches what no event reached (Edge spans written by the
// bundled collector rather than ingest, and quiet agents whose scores must
// come down), every 30 seconds in each process that runs scheduled jobs.
// AI_DEFENSE_SCHEDULE (cron with seconds) changes it; "off" turns it off.

export const DEFAULT_AI_DEFENSE_SCHEDULE = "*/30 * * * * *";

export function aiDefenseSchedule(env: Record<string, string | undefined> = process.env): string | null {
	const raw = (env.AI_DEFENSE_SCHEDULE || "").trim();
	if (["off", "false", "0", "none"].includes(raw.toLowerCase())) return null;
	if (!raw) return DEFAULT_AI_DEFENSE_SCHEDULE;
	try {
		new Croner(raw, { paused: true }).stop();
		return raw;
	} catch {
		consoleLog(`AI_DEFENSE_SCHEDULE is not a valid schedule; using ${DEFAULT_AI_DEFENSE_SCHEDULE}.`);
		return DEFAULT_AI_DEFENSE_SCHEDULE;
	}
}

let timer: Croner | null = null;

export function startAiDefense(env: Record<string, string | undefined> = process.env): boolean {
	if (timer) return true;
	const schedule = aiDefenseSchedule(env);
	if (!schedule) {
		consoleLog("AI Defense backstop is off (AI_DEFENSE_SCHEDULE); event-driven checks still run.");
		return false;
	}
	timer = new Croner(schedule, { protect: true, timezone: "UTC" }, async () => {
		try {
			const { runBackstop } = await import("@/lib/platform/rogue/engine");
			const summary = await runBackstop();
			if (summary.stoppedEarly) consoleLog(`AI Defense backstop stopped at its time budget after ${summary.environments} environments.`);
		} catch (err) {
			consoleLog(`AI Defense backstop failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	});
	return true;
}

/** For tests. */
export function stopAiDefense() {
	timer?.stop();
	timer = null;
}
