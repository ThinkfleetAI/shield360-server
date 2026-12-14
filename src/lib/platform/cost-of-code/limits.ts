import type { ClickHouseSettings } from "@clickhouse/client";
import { widgetQuerySettings } from "@/lib/platform/manage-dashboard/widget-sql-safety";

// Bounds on the Cost of code reads. They are our own statements, but over a
// caller-chosen window and the whole of otel_traces and the AI-code ledger, so
// they get the dashboard widgets' memory cap, fewer threads, at most two at a
// time, and stop when the request goes away.
//
// Rows and time are their own: a month of a busy organisation's traces is far
// more than the 10 million rows a widget may read, and the report then failed
// outright. The defaults stay well inside the tenant read login's caps
// (lib/tenancy/clickhouse-guardrails.ts: 1 billion rows, 300 seconds), which
// ClickHouse enforces whatever is asked here.

/** Statements one report runs against ClickHouse at once. */
export const MAX_CONCURRENT_STATEMENTS = 2;

function positiveInteger(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Rows one statement may read, and how long it may run, by default. */
export const DEFAULT_MAX_ROWS_TO_READ = 500_000_000;
export const DEFAULT_MAX_EXECUTION_SECONDS = 120;

/** Widget limits (memory, readonly, cancel on close) with the report's own rows, time and threads. */
export function costOfCodeQuerySettings(env: Record<string, string | undefined> = process.env): ClickHouseSettings {
	return {
		...widgetQuerySettings(env),
		max_rows_to_read: String(positiveInteger(env.SHIELD360_COST_OF_CODE_MAX_ROWS_TO_READ, DEFAULT_MAX_ROWS_TO_READ)),
		max_execution_time: positiveInteger(env.SHIELD360_COST_OF_CODE_MAX_EXECUTION_SECONDS, DEFAULT_MAX_EXECUTION_SECONDS),
		max_threads: positiveInteger(env.SHIELD360_COST_OF_CODE_MAX_THREADS, 4),
	} as ClickHouseSettings;
}

/**
 * Whether a read stopped at one of these limits (rows, time, memory) rather
 * than failing: the caller can ask for less. The error reaching us is
 * ClickHouse's message text (its `TOO_MANY_ROWS` style name travels in a
 * separate field and is lost on the way), so match the text as well.
 */
export function isReportLimitError(err: unknown): boolean {
	const message = err instanceof Error ? err.message : String(err ?? "");
	return (
		/\b(TOO_MANY_ROWS|TOO_MANY_ROWS_OR_BYTES|TIMEOUT_EXCEEDED|MEMORY_LIMIT_EXCEEDED)\b|Code: (158|159|241|396)\b/.test(message) ||
		/Limit for rows|Timeout exceeded|Memory limit \(for (query|user)\) exceeded|^Timeout error/i.test(message)
	);
}

/** Settings and cancellation for one report's reads. */
export type ReadOptions = { settings?: ClickHouseSettings; signal?: AbortSignal };

function abortError(signal: AbortSignal): Error {
	return signal.reason instanceof Error ? signal.reason : new Error("The request was aborted.");
}

/**
 * Runs `fn` over `items` with at most `limit` in flight, keeping order. Once
 * `signal` aborts no further item starts and the result rejects.
 */
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>, signal?: AbortSignal): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			if (signal?.aborted) throw abortError(signal);
			const index = next++;
			results[index] = await fn(items[index], index);
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
	return results;
}
