import type { ProvenanceRecord } from "@/lib/platform/provenance/record";
import { recordsFromTraces } from "@/lib/platform/provenance/assemble";
import type { DataRetentionSettings } from "@/lib/platform/retention/model";
import { consoleLog } from "@/utils/log";
import { provenanceEnabled } from "@/lib/platform/provenance/enabled";

// SHIELD: activity provenance — where assembled records go.
//
// Ingest hands records to a sink registered where ingest runs (register.ts,
// imported by the OTLP write path and the collector forwarder), as in-flight
// evaluation registers its tap. Nothing is registered in tests, in code that
// only reads, or when recording is switched off (enabled.ts), so assembling
// costs nothing there. Delivery never blocks or fails the export that carried
// the actions: the sink queues the records (queue.ts) and returns at once, so
// no ingest request waits for the chain or holds a database connection for
// it. A record that cannot be written is counted and logged, and the action
// is still in the tenant's traces.

export type ProvenanceSink = (tenantId: string, records: ProvenanceRecord[]) => void | Promise<void>;

let sink: ProvenanceSink | null = null;

export function registerProvenanceSink(next: ProvenanceSink | null): void {
	sink = next;
}

export function hasProvenanceSink(): boolean {
	return sink !== null && provenanceEnabled();
}

/**
 * Hands records to the sink, if there is one and recording is on. Never
 * throws and never waits for the write: resolves at once.
 */
export function deliverProvenance(tenantId: string, records: ProvenanceRecord[]): Promise<void> {
	if (!sink || !records.length || !provenanceEnabled()) return Promise.resolve();
	try {
		const pending = sink(tenantId, records);
		if (pending && typeof pending.catch === "function") {
			pending.catch((err: unknown) => {
				consoleLog(`activity provenance write failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
			});
		}
	} catch (err) {
		consoleLog(`activity provenance write failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
	}
	return Promise.resolve();
}

/**
 * Records for a decoded traces request that retention has already run over.
 * Called from applyContentPolicy; does nothing without a sink, or when the
 * tenant's organisation does not record provenance (`recording`, from its
 * content policy: ProvenanceSetting).
 */
export function captureTraceProvenance(tenantId: string, settings: DataRetentionSettings, request: Record<string, unknown>, recording: boolean): Promise<void> {
	if (!sink || !recording || !provenanceEnabled()) return Promise.resolve();
	let records: ProvenanceRecord[];
	try {
		records = recordsFromTraces(request, { tenantId, settings });
	} catch (err) {
		consoleLog(`activity provenance assembly failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
		return Promise.resolve();
	}
	return deliverProvenance(tenantId, records);
}
