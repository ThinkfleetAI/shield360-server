// SHIELD: the environment filter without reading the span attribute map.
//
// A span's environment is the OTel resource attribute
// `ResourceAttributes['deployment.environment']`; older instrumentation put it
// in the span attribute `gen_ai.environment` instead, so the environment filter
// matches either. Reading `SpanAttributes['gen_ai.environment']` makes
// ClickHouse read the whole SpanAttributes map — prompts, completions, tool
// arguments — for every row in the window: about 3.7 GiB for two million
// spans, where the resource map is 40 MiB. ClickHouse reads whole columns per
// granule, so no rewording of the condition avoids that read.
//
// `SpanEnvironment` is that one value kept as its own column, MATERIALIZED from
// the map on insert: a few kilobytes per million rows. The filter reads it in
// place of the map and matches exactly the rows it matched before.
//
// The column comes from a migration (add-otel-traces-span-environment). A
// database the migration has not reached yet would reject the column, so a
// read that fails for that reason alone is retried with the map lookup
// (common.ts): slower, never wrong.

import { OTEL_TABLES } from "./schema";
import { errorMessage } from "@/lib/platform/clickhouse/errors";

export const SPAN_ENVIRONMENT_COLUMN = "SpanEnvironment";

/** Where older instrumentation recorded the environment. */
export const SPAN_ENVIRONMENT_ATTRIBUTE = "SpanAttributes['gen_ai.environment']";

/** The OTel-standard place for a span's environment. */
export const RESOURCE_ENVIRONMENT_ATTRIBUTE = "ResourceAttributes['deployment.environment']";

/**
 * Adds the column, then fills it for the parts already written. Parts not yet
 * filled compute it from the map when read, so results are the same throughout.
 */
export const SPAN_ENVIRONMENT_COLUMN_QUERIES: readonly string[] = [
	`ALTER TABLE ${OTEL_TABLES.traces} ADD COLUMN IF NOT EXISTS ${SPAN_ENVIRONMENT_COLUMN} LowCardinality(String) MATERIALIZED ${SPAN_ENVIRONMENT_ATTRIBUTE}`,
	`ALTER TABLE ${OTEL_TABLES.traces} MATERIALIZE COLUMN ${SPAN_ENVIRONMENT_COLUMN}`,
];

/**
 * The environment filter over `otel_traces`. `quotedList` is an already
 * escaped, comma-separated list of string literals.
 */
export function environmentWhereSql(quotedList: string): string {
	return `(${RESOURCE_ENVIRONMENT_ATTRIBUTE} IN (${quotedList}) OR ${SPAN_ENVIRONMENT_COLUMN} IN (${quotedList}))`;
}

const COLUMN_IN = `${SPAN_ENVIRONMENT_COLUMN} IN (`;

/** The same SQL reading the span attribute map in place of the column. */
export function withSpanEnvironmentFromMap(query: string): string {
	return query.split(COLUMN_IN).join(`${SPAN_ENVIRONMENT_ATTRIBUTE} IN (`);
}

/** Whether `query` uses the column (and so can fall back to the map). */
export function usesSpanEnvironmentColumn(query: unknown): query is string {
	return typeof query === "string" && query.includes(COLUMN_IN);
}

/** Whether a read failed only because the table has no `SpanEnvironment` yet. */
export function isMissingSpanEnvironmentColumn(err: unknown): boolean {
	if (!err) return false;
	return new RegExp(
		`(identifier|Missing columns:|no column)\\s*'?${SPAN_ENVIRONMENT_COLUMN}'?`,
		"i"
	).test(errorMessage(err));
}
