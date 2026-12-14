import { Cron as Croner } from "croner";
import { consoleLog } from "@/utils/log";

// SHIELD: managed relay — the sender's schedule, in each process that runs
// scheduled jobs: every 5 minutes by default (sender.ts claims each relay, so
// several workers are safe). MANAGED_RELAY_SCHEDULE (cron with seconds)
// changes it; "off" turns it off. SHIELD360_MANAGED_RELAY=off is the kill
// switch: the tick then sends and applies nothing.

export const DEFAULT_MANAGED_RELAY_SCHEDULE = "41 */5 * * * *";

export function managedRelaySchedule(env: Record<string, string | undefined> = process.env): string | null {
	const raw = (env.MANAGED_RELAY_SCHEDULE || "").trim();
	if (["off", "false", "0", "none"].includes(raw.toLowerCase())) return null;
	if (!raw) return DEFAULT_MANAGED_RELAY_SCHEDULE;
	try {
		new Croner(raw, { paused: true }).stop();
		return raw;
	} catch {
		consoleLog(`MANAGED_RELAY_SCHEDULE is not a valid schedule; using ${DEFAULT_MANAGED_RELAY_SCHEDULE}.`);
		return DEFAULT_MANAGED_RELAY_SCHEDULE;
	}
}

let timer: Croner | null = null;

export function startManagedRelay(env: Record<string, string | undefined> = process.env): boolean {
	if (timer) return true;
	const schedule = managedRelaySchedule(env);
	if (!schedule) return false;
	timer = new Croner(schedule, { protect: true, timezone: "UTC" }, async () => {
		const { runRelayTick } = await import("@/lib/managed/relay/sender");
		await runRelayTick();
	});
	return true;
}

/** For tests. */
export function stopManagedRelay() {
	timer?.stop();
	timer = null;
}
