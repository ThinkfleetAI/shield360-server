import { consoleLog } from "@/utils/log";

// SHIELD: immediate delivery.
//
// A notification queued for an alert (lib/alerts/store.queueNotification) is
// sent straight away, out of band, rather than waiting for the delivery job's
// next one-minute tick. Nothing about how it is sent changes:
//
// - It is the delivery job's own code (processDeliveries), narrowed to the
//   alerts just queued. Each delivery is claimed with the same conditional
//   lease, so the job running at the same moment, on this pod or another,
//   never sends it a second time. Whoever loses the claim skips it.
// - Only deliveries already due are sent: a notification waiting out quiet
//   hours keeps waiting. Maintenance windows, snoozes and flapping are checked
//   again at send, as the job checks them.
// - A failure is left for the job: it reschedules with the same backoff, and
//   the job is the retry path.
//
// Never awaited by whoever queued the notification, and never throws: an
// alert is recorded and queued whether or not this send works.
//
// ALERTS_IMMEDIATE_DELIVERY=false turns it off (the job then sends everything,
// as before). It is off under Jest unless a test turns it on, so suites that
// drive the delivery job themselves are not raced by a real send.

let pending = new Set<string>();
let scheduled = false;
let running: Promise<void> | null = null;

/** The most alerts sent in one pass; the rest wait for the next pass or the job. */
const MAX_PER_PASS = 50;

export function immediateDeliveryEnabled(env: Record<string, string | undefined> = process.env): boolean {
	const flag = (env.ALERTS_IMMEDIATE_DELIVERY || "").trim().toLowerCase();
	if (flag === "false" || flag === "0" || flag === "off") return false;
	if (env.NODE_ENV === "test" && flag !== "true") return false;
	return true;
}

type Sender = (alertEventIds: string[]) => Promise<unknown>;

const defaultSender: Sender = async (alertEventIds) => {
	const { processDeliveries } = await import("@/lib/alerts/delivery");
	return processDeliveries({ alertEventIds, limit: MAX_PER_PASS * 5 });
};

let sender: Sender = defaultSender;

/** For tests: what sends, and a way back to the real one. */
export function setImmediateSender(next: Sender | null) {
	sender = next || defaultSender;
}

async function drain(): Promise<void> {
	while (pending.size) {
		const ids = Array.from(pending).slice(0, MAX_PER_PASS);
		ids.forEach((id) => pending.delete(id));
		try {
			await sender(ids);
		} catch (err) {
			// The job will pick these up on its next tick.
			consoleLog(`Immediate alert delivery failed; the delivery job will retry: ${err instanceof Error ? err.name : "error"}`);
		}
	}
}

/**
 * Sends the due notifications of `alertEventId` now, without waiting. Calls
 * within the same turn of the event loop are sent together.
 */
export function deliverSoon(alertEventId: string, env: Record<string, string | undefined> = process.env): void {
	if (!alertEventId || !immediateDeliveryEnabled(env)) return;
	if (pending.size >= 10_000) return; // the job will catch up; never grow without bound
	pending.add(alertEventId);
	kick();
}

function kick() {
	if (scheduled) return;
	scheduled = true;
	setImmediate(() => {
		scheduled = false;
		// One pass at a time per process; ids queued meanwhile join the loop.
		if (running) return;
		running = drain().finally(() => {
			running = null;
			// Queued between the loop's last check and now.
			if (pending.size) kick();
		});
	});
}

/** For tests: resolves once everything queued so far has been attempted. */
export async function flushImmediateDeliveries(): Promise<void> {
	for (let i = 0; i < 100; i++) {
		await new Promise((resolve) => setImmediate(resolve));
		if (running) await running;
		if (!pending.size && !scheduled && !running) return;
	}
}

/** For tests. */
export function resetImmediateDeliveries() {
	pending = new Set();
	scheduled = false;
	running = null;
	sender = defaultSender;
}
