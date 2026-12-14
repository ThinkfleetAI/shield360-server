// SHIELD: the trace list's key phase on the slim index.
//
// The list (request/list-page.ts) picks a page's keys first and reads full
// rows only for them. Picking keys from otel_traces still reads every filtered
// column of every span in the window — and a model, provider or environment
// filter is a lookup in the SpanAttributes map, which ClickHouse reads whole.
// The index (schema.ts) holds Timestamp, TraceId, SpanId and the same filter
// dimensions as narrow columns, ordered by (environment, Timestamp), so the
// key phase reads only it. Same filter, same order (Timestamp DESC, SpanId
// DESC), same rows: the index is filled from the same inserts.
//
// Used only where the index holds every hour the window touches and the filter
// can be stated over its columns; otherwise the key phase reads otel_traces.

import type { MetricParams } from "@/lib/platform/common";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { HOUR_SECONDS, rangeCovered, readCoverage } from "./coverage";
import { dimensionWhere, rollupTablesFor, windowSeconds } from "./plan";
import { rollupReadsEnabled } from "./reads";

type Runner = (query: string) => Promise<{ data?: unknown; err?: unknown }>;

export type IndexKeyPlan = { table: string; where: string };

/** The index table and filter for a list's key phase, or null. */
export async function indexKeyPlan(
	params: MetricParams & Record<string, any>,
	opts: { tracesTable: string; run: Runner }
): Promise<IndexKeyPlan | null> {
	if (!rollupReadsEnabled() || !params.databaseConfigId) return null;
	const tables = rollupTablesFor(opts.tracesTable);
	if (!tables) return null;
	const window = windowSeconds(params.timeLimit);
	if (!window) return null;
	const dims = dimensionWhere(params);
	if (dims === null) return null;
	const coverage = await readCoverage(opts.tracesTable, opts.run, params.databaseConfigId);
	const from = Math.floor(window.start / HOUR_SECONDS) * HOUR_SECONDS;
	const to = Math.ceil((window.end + 1) / HOUR_SECONDS) * HOUR_SECONDS;
	if (!rangeCovered(coverage.index, from, to)) return null;
	const start = escapeClickHouseString(String(params.timeLimit.start));
	const end = escapeClickHouseString(String(params.timeLimit.end));
	return {
		table: tables.index,
		where: `Timestamp >= parseDateTimeBestEffort('${start}') AND Timestamp <= parseDateTimeBestEffort('${end}') AND ${dims}`,
	};
}
