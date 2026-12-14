import { intelligenceDataCollector } from "@/lib/platform/common";
import { SHIELD360_EVALUATION_COVERAGE_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import type { JobOutcome } from "@/lib/platform/evaluation/in-flight/buffer";
import type { InFlightRef } from "@/lib/platform/evaluation/in-flight/select";

// SHIELD: in-flight evaluation — coverage: what became of each span an
// evaluation applied to. Written in small batches so a busy tenant is a few
// inserts a second, not one per span. Rows hold ids, an outcome and a reason;
// never content.

export type CoverageOutcome = JobOutcome | "skipped";

export const COVERAGE_OUTCOMES: readonly CoverageOutcome[] = ["evaluated", "skipped", "expired", "failed", "capped"];

export type CoverageCounts = Record<CoverageOutcome, number>;

type Row = {
	span_id: string;
	trace_id: string;
	span_time: string;
	service_name: string;
	outcome: CoverageOutcome;
	reason: string;
};

const FLUSH_MS = 2_000;
const FLUSH_ROWS = 500;
/** Rows waiting for one tenant beyond this are counted as lost rather than held. */
const MAX_PENDING_PER_TENANT = 5_000;

const REASON = /^[a-z_]{1,32}$/;
const ID = /^[0-9a-f]{0,32}$/;

export class CoverageRecorder {
	private readonly pending = new Map<string, Row[]>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	lost = 0;

	constructor(private readonly write: (tenantId: string, rows: Row[]) => Promise<unknown> = writeRows) {}

	record(tenantId: string, ref: InFlightRef, outcome: CoverageOutcome, reason: string): void {
		const rows = this.pending.get(tenantId) || [];
		if (rows.length >= MAX_PENDING_PER_TENANT) {
			this.lost += 1;
			return;
		}
		rows.push({
			span_id: ID.test(ref.spanId) ? ref.spanId : "",
			trace_id: ID.test(ref.traceId) ? ref.traceId : "",
			span_time: String(ref.startTime || "").slice(0, 32),
			service_name: String(ref.serviceName || "").slice(0, 256),
			outcome,
			reason: REASON.test(reason) ? reason : "other",
		});
		this.pending.set(tenantId, rows);
		if (rows.length >= FLUSH_ROWS) void this.flush();
		else this.schedule();
	}

	pendingCount(): number {
		let n = 0;
		this.pending.forEach((rows) => {
			n += rows.length;
		});
		return n;
	}

	async flush(): Promise<void> {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		const batches = Array.from(this.pending.entries());
		this.pending.clear();
		await Promise.all(
			batches.map(async ([tenantId, rows]) => {
				try {
					await this.write(tenantId, rows);
				} catch {
					this.lost += rows.length;
				}
			})
		);
	}

	private schedule(): void {
		if (this.timer) return;
		this.timer = setTimeout(() => void this.flush(), FLUSH_MS);
		(this.timer as { unref?: () => void }).unref?.();
	}
}

async function writeRows(tenantId: string, rows: Row[]): Promise<void> {
	const { err } = await intelligenceDataCollector({ table: SHIELD360_EVALUATION_COVERAGE_TABLE_NAME, values: rows }, "insert", tenantId);
	if (err) throw new Error(String(err));
}

/** A time bound as ClickHouse reads it, or null when it is not a time. */
export function clickhouseTime(value: unknown): string | null {
	if (typeof value !== "string" && !(value instanceof Date)) return null;
	const date = new Date(value as string);
	if (Number.isNaN(date.getTime())) return null;
	return date.toISOString().slice(0, 19).replace("T", " ");
}

/** Counts by outcome in [start, end] for one environment. */
export async function coverageCounts(databaseConfigId: string, start: unknown, end: unknown): Promise<{ data?: CoverageCounts; err?: string }> {
	const from = clickhouseTime(start);
	const to = clickhouseTime(end);
	if (!from || !to) return { err: "time" };
	const query = `
		SELECT outcome, count() AS n
		FROM ${SHIELD360_EVALUATION_COVERAGE_TABLE_NAME}
		WHERE created_at >= toDateTime('${from}', 'UTC') AND created_at <= toDateTime('${to}', 'UTC')
		GROUP BY outcome
	`;
	const { data, err } = await intelligenceDataCollector({ query }, "query", databaseConfigId);
	const counts = Object.fromEntries(COVERAGE_OUTCOMES.map((o) => [o, 0])) as CoverageCounts;
	if (err) {
		// No table yet reads as nothing yet.
		if (/UNKNOWN_TABLE|doesn't exist|does not exist/i.test(String(err))) return { data: counts };
		return { err: String(err) };
	}
	for (const row of (data as Array<{ outcome?: string; n?: number | string }>) || []) {
		if (row?.outcome && (COVERAGE_OUTCOMES as readonly string[]).includes(row.outcome)) counts[row.outcome as CoverageOutcome] += Number(row.n) || 0;
	}
	return { data: counts };
}

/** What became of one span, when an in-flight evaluation applied to it. */
export async function coverageForSpan(databaseConfigId: string | undefined, spanId: string): Promise<{ outcome: CoverageOutcome; reason: string } | null> {
	if (!/^[0-9a-f]{16}$/.test(spanId)) return null;
	const query = `
		SELECT outcome, reason
		FROM ${SHIELD360_EVALUATION_COVERAGE_TABLE_NAME}
		WHERE span_id = '${spanId}'
		ORDER BY created_at DESC
		LIMIT 1
	`;
	const { data, err } = await intelligenceDataCollector({ query }, "query", databaseConfigId);
	const row = !err && Array.isArray(data) ? (data[0] as { outcome?: string; reason?: string } | undefined) : undefined;
	if (!row?.outcome || !(COVERAGE_OUTCOMES as readonly string[]).includes(row.outcome)) return null;
	return { outcome: row.outcome as CoverageOutcome, reason: row.reason || "" };
}
