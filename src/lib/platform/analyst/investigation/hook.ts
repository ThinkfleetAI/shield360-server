import { consoleLog } from "@/utils/log";
import type { AlertForQueue } from "./enqueue";

// The alerts store's one call into the analyst: hand it a newly raised alert.
// Returns at once. The enqueue runs on its own, loaded on first use so the
// alerts path never pulls the analyst in eagerly, and anything it throws is
// logged here — an alert is recorded and routed whether or not the analyst
// could look at it.

export function queueAlertInvestigation(alert: AlertForQueue): void {
	try {
		void import("./enqueue")
			.then(({ enqueueAlertInvestigation }) => enqueueAlertInvestigation(alert))
			.catch((err: unknown) => {
				consoleLog(`AI analyst could not queue an investigation: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			});
	} catch {
		// Never let the analyst reach the alert's own path.
	}
}
