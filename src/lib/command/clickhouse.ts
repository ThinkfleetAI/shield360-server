import createClickhousePool from "@/lib/platform/clickhouse/clickhouse-client";
import { applyTelemetryTables } from "@/lib/platform/clickhouse/endpoint";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { readerConfigFor } from "@/lib/tenancy/read-credentials";
import type { TrafficSource } from "@/lib/platform/traffic/organisation";

// SHIELD: Command — how the organization-wide summary reads ClickHouse.
//
// The normal read paths (intelligenceDataCollector, connectorReadDataCollector)
// resolve a config id against the session's current project, so a config of
// any other project reads as "not found". Like Live traffic
// (lib/platform/traffic/organisation.ts), this reads the configs of the
// caller's project list directly — never an id from the request — on the
// config's SELECT-only reader login, read-only, stopped on the server after a
// few seconds and cancelled with the project. Collector tables are refused
// without the config's tenant predicate.
//
// Every read of one request (ClickHouse and Prisma alike) goes through one
// shared limiter, so the number of reads in flight is bounded across all
// projects and environments, not only the number of projects.

export const READ_LIMITS = {
	/** Reads in flight at once for one request, across every project and environment. */
	concurrent: 8,
	/** How long one ClickHouse read may run on the server. */
	queryTimeoutSeconds: 8,
} as const;

/** A counting semaphore. A waiter whose signal aborts leaves the queue and rejects. */
export class ReadLimiter {
	private active = 0;
	private readonly queue: { start: () => void; signal?: AbortSignal; onAbort: () => void }[] = [];
	/** The most reads that were ever in flight at once (for tests and logs). */
	peak = 0;

	constructor(readonly limit: number = READ_LIMITS.concurrent) {}

	async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		await this.acquire(signal);
		try {
			signal?.throwIfAborted();
			return await work();
		} finally {
			this.release();
		}
	}

	private acquire(signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted();
		if (this.active < this.limit) {
			this.active++;
			this.peak = Math.max(this.peak, this.active);
			return Promise.resolve();
		}
		return new Promise<void>((resolve, reject) => {
			const entry = {
				signal,
				start: () => {
					signal?.removeEventListener("abort", entry.onAbort);
					this.active++;
					this.peak = Math.max(this.peak, this.active);
					resolve();
				},
				onAbort: () => {
					const index = this.queue.indexOf(entry);
					if (index >= 0) this.queue.splice(index, 1);
					reject(signal?.reason ?? new Error("aborted"));
				},
			};
			signal?.addEventListener("abort", entry.onAbort, { once: true });
			this.queue.push(entry);
		});
	}

	private release() {
		this.active--;
		const next = this.queue.shift();
		if (next) next.start();
	}
}

export type ReadContext = { signal: AbortSignal; limiter: ReadLimiter };

type Row = Record<string, unknown>;

/**
 * One read of one listed config. `tenant`: the query reads collector tables
 * and must carry this config's tenant predicate. A table nobody has written
 * yet is empty. A driver error becomes a plain one: its message can carry a
 * host or a query.
 */
export async function readConfig(
	source: TrafficSource,
	query: string,
	context: ReadContext,
	options: { params?: Record<string, unknown>; tenant?: boolean } = {}
): Promise<Row[]> {
	if (options.tenant && !query.includes(tenantPredicate(source.id))) {
		throw new Error("A collector query was about to run without its tenant filter.");
	}
	return context.limiter.run(async () => {
		const config = await readerConfigFor(source.config);
		const pool = createClickhousePool(config);
		const client = await pool.acquire();
		try {
			context.signal.throwIfAborted();
			const result = await client.query({
				query: applyTelemetryTables(query, config),
				format: "JSONEachRow",
				...(options.params ? { query_params: options.params } : {}),
				clickhouse_settings: { readonly: "1", max_execution_time: READ_LIMITS.queryTimeoutSeconds },
				abort_signal: context.signal,
			});
			const rows = (await result.json()) as unknown;
			return Array.isArray(rows) ? (rows as Row[]) : [];
		} catch (err) {
			if (isMissingTable(err)) return [];
			throw new Error(context.signal.aborted ? "aborted" : "ClickHouse read failed");
		} finally {
			pool.release(client);
		}
	}, context.signal);
}
