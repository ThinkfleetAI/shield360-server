import type { OtlpSignal } from "@/lib/platform/otlp/decode";
import { runSpamFilters } from "@/lib/platform/spam-filters/engine";
import { recordSpamFilterCounts, spamFiltersFor } from "@/lib/platform/spam-filters/store";
import { consoleLog } from "@/utils/log";

// SHIELD: spam filters — the step every OTLP entrance runs (the API-key
// route, the device route and the platform's own write, through ingestOtlp
// and forwardRetainedToCollector), after the request is decoded and the log
// pipeline has run, and before data retention, enrichment and storage. So
// what a rule drops is never stored, metered against the allowance, or sent
// on to the bundled collector; and whatever is kept still goes through data
// retention and secret scrubbing exactly as before.
//
// Never throws: rules that cannot be read or run leave the request as it came.

export async function applySpamFilters(databaseConfigId: string, signal: OtlpSignal, request: Record<string, unknown>): Promise<void> {
	const compiled = await spamFiltersFor(databaseConfigId);
	if (!compiled) return;
	try {
		const counts = runSpamFilters(compiled, signal, request);
		recordSpamFilterCounts(databaseConfigId, counts);
	} catch (err) {
		consoleLog(`Spam filters did not run: ${err instanceof Error ? err.name : "error"}`);
	}
}
