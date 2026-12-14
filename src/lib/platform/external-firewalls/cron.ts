import { consoleLog } from "@/utils/log";

// SHIELD: external firewalls — every minute, take blocks past their TTL off
// the external firewalls and retry entries that failed (with backoff). Off
// with SHIELD360_EXTERNAL_FIREWALL_SWEEP=off. Each firewall syncs under its
// own lock, so every replica may run it.

const INTERVAL_MS = 60_000;
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

export function startExternalFirewallSweep(env: Record<string, string | undefined> = process.env): boolean {
	if (timer || env.SHIELD360_EXTERNAL_FIREWALL_SWEEP === "off") return false;
	timer = setInterval(async () => {
		if (running) return;
		running = true;
		try {
			const { sweepExternalFirewalls } = await import("./service");
			const { failed } = await sweepExternalFirewalls();
			if (failed) consoleLog(`external firewall sweep: ${failed} firewall(s) could not be synced`);
		} catch (error) {
			consoleLog("external firewall sweep error", (error as Error)?.name ?? "error");
		} finally {
			running = false;
		}
	}, INTERVAL_MS);
	timer.unref?.();
	return true;
}

export function stopExternalFirewallSweep() {
	if (timer) clearInterval(timer);
	timer = null;
}
