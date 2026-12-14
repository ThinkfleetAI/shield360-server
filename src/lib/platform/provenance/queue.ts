import type { ProvenanceRecord } from "@/lib/platform/provenance/record";
import { consoleLog } from "@/utils/log";

// SHIELD: activity provenance — delivery off the ingest path.
//
// Ingest hands records here and returns at once: nothing on an ingest request
// waits for, or holds a database connection for, provenance. Each pod keeps a
// bounded in-memory queue drained in the background:
//
//   - at most one write in flight per tenant per pod: records that arrive
//     for a tenant while its write runs are coalesced into the next one (at
//     most MAX_BATCH records per write), so the chain head is locked once per
//     batch, not once per request;
//   - at most CONCURRENCY writes in flight per pod across all tenants, so
//     provenance can never take more than that many pooled connections;
//   - at most MAX_QUEUED records waiting. Past that the oldest are dropped,
//     counted and logged. A dropped record never got a sequence number, so
//     the chain stays gapless and verifiable: it is simply not chained (the
//     action is still in the tenant's traces).
//
// Tests drain the queue (drainProvenanceQueue) before they end, and reset it
// (resetProvenanceQueue), so nothing logs after a test has finished.

export type ProvenanceWriter = (tenantId: string, records: ProvenanceRecord[]) => Promise<unknown>;

export type ProvenanceQueueStats = {
	/** Records waiting. */
	queued: number;
	/** Writes running. */
	inFlight: number;
	/** Records handed to the writer that it wrote. */
	written: number;
	/** Records the writer failed on (not chained). */
	failed: number;
	/** Records dropped because the queue was full (not chained). */
	dropped: number;
};

const DEFAULTS = { maxQueued: 20_000, concurrency: 4, maxBatch: 2_000, dropLogIntervalMs: 60_000 };

type Entry = { tenantId: string; records: ProvenanceRecord[] };

let options = { ...DEFAULTS };
let writer: ProvenanceWriter | null = null;
let entries: Entry[] = [];
let queued = 0;
const running = new Set<string>();
let stats = { written: 0, failed: 0, dropped: 0 };
let lastDropLog = 0;
let droppedSinceLog = 0;
let idleWaiters: (() => void)[] = [];

const errorText = (err: unknown) => String(err instanceof Error ? err.message : err).slice(0, 200);

/** Sets the writer (and, in tests, the limits). */
export function configureProvenanceQueue(next: { writer?: ProvenanceWriter | null } & Partial<typeof DEFAULTS>): void {
	const { writer: w, ...limits } = next;
	if (w !== undefined) writer = w;
	options = { ...options, ...limits };
}

export function provenanceQueueStats(): ProvenanceQueueStats {
	return { queued, inFlight: running.size, ...stats };
}

/** Queues records for the tenant's chain. Never throws, never waits. */
export function enqueueProvenance(tenantId: string, records: ProvenanceRecord[]): void {
	if (!writer || !records.length) return;
	entries.push({ tenantId, records: records.slice() });
	queued += records.length;
	trim();
	pump();
}

function trim(): void {
	let dropped = 0;
	while (queued > options.maxQueued && entries.length) {
		const oldest = entries[0];
		const over = queued - options.maxQueued;
		if (oldest.records.length <= over) {
			entries.shift();
			dropped += oldest.records.length;
			queued -= oldest.records.length;
		} else {
			oldest.records.splice(0, over);
			dropped += over;
			queued -= over;
		}
	}
	if (!dropped) return;
	stats.dropped += dropped;
	droppedSinceLog += dropped;
	const now = Date.now();
	if (now - lastDropLog >= options.dropLogIntervalMs) {
		consoleLog(`activity provenance queue full: dropped ${droppedSinceLog} records (not chained; ${stats.dropped} since start)`);
		lastDropLog = now;
		droppedSinceLog = 0;
	}
}

/** Takes up to maxBatch of one tenant's waiting records, oldest first. */
function take(tenantId: string): ProvenanceRecord[] {
	const batch: ProvenanceRecord[] = [];
	const rest: Entry[] = [];
	for (const entry of entries) {
		if (entry.tenantId !== tenantId || batch.length >= options.maxBatch) {
			rest.push(entry);
			continue;
		}
		const room = options.maxBatch - batch.length;
		if (entry.records.length <= room) batch.push(...entry.records);
		else {
			batch.push(...entry.records.slice(0, room));
			rest.push({ tenantId, records: entry.records.slice(room) });
		}
	}
	entries = rest;
	queued -= batch.length;
	return batch;
}

function pump(): void {
	while (writer && running.size < options.concurrency) {
		const next = entries.find((e) => !running.has(e.tenantId));
		if (!next) break;
		const tenantId = next.tenantId;
		const batch = take(tenantId);
		running.add(tenantId);
		void run(writer, tenantId, batch);
	}
	if (!running.size && !entries.length) settle();
}

async function run(write: ProvenanceWriter, tenantId: string, batch: ProvenanceRecord[]): Promise<void> {
	try {
		await write(tenantId, batch);
		stats.written += batch.length;
	} catch (err) {
		stats.failed += batch.length;
		consoleLog(`activity provenance write failed (${batch.length} records not chained): ${errorText(err)}`);
	} finally {
		running.delete(tenantId);
		pump();
	}
}

function settle(): void {
	const waiters = idleWaiters;
	idleWaiters = [];
	for (const resolve of waiters) resolve();
}

/** Resolves once nothing is queued or running. */
export function drainProvenanceQueue(): Promise<void> {
	if (!running.size && !entries.length) return Promise.resolve();
	return new Promise((resolve) => idleWaiters.push(resolve));
}

/** Forgets what is waiting and the counters, and restores the default limits (tests). */
export function resetProvenanceQueue(): void {
	entries = [];
	queued = 0;
	stats = { written: 0, failed: 0, dropped: 0 };
	lastDropLog = 0;
	droppedSinceLog = 0;
	options = { ...DEFAULTS };
	if (!running.size) settle();
}
