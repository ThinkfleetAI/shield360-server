import { createHash } from "crypto";
import { gunzipSync, gzipSync } from "zlib";
import prisma from "@/lib/prisma";
import { isValidTenantId } from "@/lib/platform/collector/tenant";

// SHIELD: durable ingest. An exporter drops its batch when the answer takes
// too long, and ClickHouse sometimes does (an hourly report saturating a
// small server). So a write gets a time budget: what ClickHouse has not taken
// within it is kept here, in Postgres, and the sender is answered at once.
// The drainer (spool-cron.ts) writes kept batches later, with backoff, and
// deletes each only once ClickHouse has taken it.
//
// Every batch carries a deduplication token, the same on the first attempt
// and every replay, so an original insert that lands late and its replay are
// stored once. When the spool is over its cap the write is refused (503) and
// the exporter keeps the batch: nothing is dropped silently.

/** How long a write may wait on ClickHouse before its rows are kept for later. */
export const INSERT_BUDGET_MS = positive(process.env.INGEST_INSERT_BUDGET_MS, 8_000);
/** Past this many stored bytes the spool refuses new batches (the sender retries). */
export const SPOOL_MAX_BYTES = positive(process.env.INGEST_SPOOL_MAX_BYTES, 2 * 1024 ** 3);
const DRAIN_BATCH = 20;
const DRAIN_BUDGET_MS = 45_000;
const DRAIN_LEASE_MS = 120_000;
const BACKOFF_MIN_MS = 10_000;
const BACKOFF_MAX_MS = 10 * 60_000;
const SIZE_TTL_MS = 30_000;

function positive(raw: string | undefined, fallback: number): number {
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 ? n : fallback;
}

export type SpoolTable = { table: string; values: unknown[]; token: string };
export type InsertFn = (databaseConfigId: string, table: string, values: unknown[], token: string) => Promise<{ err?: unknown }>;

/** The same token for the same rows: a replay and a late original insert land once. */
export function dedupToken(databaseConfigId: string, table: string, values: unknown[]): string {
	return createHash("sha256").update(databaseConfigId).update("\u0000").update(table).update("\u0000").update(JSON.stringify(values)).digest("hex");
}

export const encodeRows = (values: unknown[]) => gzipSync(Buffer.from(JSON.stringify(values)));
export const decodeRows = (bytes: Uint8Array): unknown[] => JSON.parse(gunzipSync(Buffer.from(bytes)).toString("utf8"));

/** The promise's value, or "timeout" once `ms` has passed (the promise keeps running). */
export async function withinBudget<T>(promise: Promise<T>, ms: number): Promise<T | "timeout"> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => resolve("timeout"), ms);
		timer.unref?.();
	});
	try {
		return await Promise.race([promise, late]);
	} finally {
		clearTimeout(timer);
	}
}

let sized: { at: number; bytes: number } | null = null;

async function spoolBytes(now: number): Promise<number> {
	if (sized && now - sized.at < SIZE_TTL_MS) return sized.bytes;
	const agg = await prisma.ingestSpool.aggregate({ _sum: { byteSize: true } });
	sized = { at: now, bytes: agg._sum.byteSize ?? 0 };
	return sized.bytes;
}

/** For tests. */
export function resetSpoolSizeCache() {
	sized = null;
}

/**
 * Keeps batches for the drainer. False when they could not be kept (the
 * spool is full or Postgres refused): the caller answers 503 so the sender
 * keeps them.
 */
export async function spoolTables(databaseConfigId: string, signal: string, tables: SpoolTable[], reason: string, now = Date.now()): Promise<boolean> {
	if (!isValidTenantId(databaseConfigId) || !tables.length) return false;
	try {
		const data = tables.map(({ table, values, token }) => {
			const rows = encodeRows(values);
			return { databaseConfigId, signal, tableName: table, dedupToken: token, rows, rowCount: values.length, byteSize: rows.length };
		});
		const incoming = data.reduce((n, d) => n + d.byteSize, 0);
		if ((await spoolBytes(now)) + incoming > SPOOL_MAX_BYTES) {
			console.error(`[ingest:spool] full (${SPOOL_MAX_BYTES} bytes): refusing ${incoming} bytes for ${databaseConfigId}; the sender keeps them`);
			return false;
		}
		await prisma.ingestSpool.createMany({ data });
		if (sized) sized.bytes += incoming;
		const rows = data.reduce((n, d) => n + d.rowCount, 0);
		console.warn(`[ingest:spool] kept ${rows} ${signal} row(s) in ${data.length} batch(es) for ${databaseConfigId} (${reason})`);
		return true;
	} catch (err) {
		console.error(`[ingest:spool] could not keep a batch for ${databaseConfigId}: ${err instanceof Error ? err.message : String(err)}`);
		return false;
	}
}

export function backoffMs(attempts: number): number {
	return Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.max(0, attempts - 1));
}

export type DrainResult = { written: number; failed: number; rows: number; remaining: number };

/** Writes kept batches, oldest first, until the budget runs out. One drainer at a time. */
export async function drainSpool(insert: InsertFn, budgetMs = DRAIN_BUDGET_MS, clock: () => number = Date.now): Promise<DrainResult | { skipped: true }> {
	const { withLease } = await import("@/lib/scheduler/lease");
	const leased = await withLease("ingest-spool-drain", DRAIN_LEASE_MS, async () => {
		const start = clock();
		const result: DrainResult = { written: 0, failed: 0, rows: 0, remaining: 0 };
		while (clock() - start < budgetMs) {
			const due = await prisma.ingestSpool.findMany({ where: { nextAttemptAt: { lte: new Date(clock()) } }, orderBy: { createdAt: "asc" }, take: DRAIN_BATCH });
			if (!due.length) break;
			for (const row of due) {
				if (clock() - start >= budgetMs) break;
				let error: string | null = null;
				try {
					const { err } = await insert(row.databaseConfigId, row.tableName, decodeRows(row.rows), row.dedupToken);
					if (err) error = typeof err === "string" ? err : err instanceof Error ? err.message : JSON.stringify(err);
				} catch (e) {
					error = e instanceof Error ? e.message : String(e);
				}
				if (!error) {
					await prisma.ingestSpool.delete({ where: { id: row.id } });
					result.written += 1;
					result.rows += row.rowCount;
					if (sized) sized.bytes = Math.max(0, sized.bytes - row.byteSize);
				} else {
					const attempts = row.attempts + 1;
					await prisma.ingestSpool.update({ where: { id: row.id }, data: { attempts, lastError: error.slice(0, 500), nextAttemptAt: new Date(clock() + backoffMs(attempts)) } });
					result.failed += 1;
				}
			}
		}
		result.remaining = await prisma.ingestSpool.count();
		if (result.written || result.failed || result.remaining) console.log(`[ingest:spool] drained ${result.written} batch(es) (${result.rows} rows), ${result.failed} failed, ${result.remaining} kept`);
		return result;
	});
	return leased.ran ? leased.result : { skipped: true };
}
