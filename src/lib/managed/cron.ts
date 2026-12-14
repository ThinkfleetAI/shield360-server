import { Cron as Croner } from "croner";
import { consoleLog } from "@/utils/log";

// SHIELD: managed tiers — every minute, in each process that runs scheduled
// jobs: action requests nobody decided within 72 hours lapse, and timed
// actions (a playbook's longest duration, or the request's) are undone when
// their time is up (actions.ts: sweepManagedActions). Each row is claimed
// before it changes, so several workers are safe. MANAGED_ACTIONS_SCHEDULE
// (cron with seconds) changes it; "off" turns it off.

export const DEFAULT_MANAGED_ACTIONS_SCHEDULE = "17 * * * * *";

export function managedActionsSchedule(env: Record<string, string | undefined> = process.env): string | null {
	const raw = (env.MANAGED_ACTIONS_SCHEDULE || "").trim();
	if (["off", "false", "0", "none"].includes(raw.toLowerCase())) return null;
	if (!raw) return DEFAULT_MANAGED_ACTIONS_SCHEDULE;
	try {
		new Croner(raw, { paused: true }).stop();
		return raw;
	} catch {
		consoleLog(`MANAGED_ACTIONS_SCHEDULE is not a valid schedule; using ${DEFAULT_MANAGED_ACTIONS_SCHEDULE}.`);
		return DEFAULT_MANAGED_ACTIONS_SCHEDULE;
	}
}

let timer: Croner | null = null;

export function startManagedActionSweep(env: Record<string, string | undefined> = process.env): boolean {
	if (timer) return true;
	const schedule = managedActionsSchedule(env);
	if (!schedule) return false;
	timer = new Croner(schedule, { protect: true, timezone: "UTC" }, async () => {
		try {
			const { sweepManagedActions } = await import("@/lib/managed/actions");
			await sweepManagedActions();
		} catch (err) {
			consoleLog(`Managed action sweep failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	});
	return true;
}

/** For tests. */
export function stopManagedActionSweep() {
	timer?.stop();
	timer = null;
}
