// SHIELD: release tracking — one small hourly table for the Releases page.
//
// The Releases apps list and each app's release list read 30 days of
// otel_traces. This table holds just what they need, per hour, application
// and release, for AI calls only (coding agents left out), filled on insert
// by one materialized view and rebuilt for the past by the existing backfill
// job (backfill.ts), last 30 days only. It is a coverage target of its own
// (`release_1h` in shield360_trace_rollup_state), so creating, replacing or
// dropping it never touches what rollup_1h, rollup_1d or the index are
// trusted to hold.
//
// Kept narrow on purpose: every insert into otel_traces already runs the
// other views. The view's WHERE drops every span that is not an AI call
// before anything is grouped, and the rows it writes are one per (hour,
// application, release) in the block — a handful per insert.
//
// No tenant column: each project's environment has its own database
// (tenancy), as the other rollup tables.

import { createHash } from "crypto";
import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import { HAS_LLM_SPAN_SQL } from "@/lib/platform/generation-health/sql";
import { RELEASE_SQL } from "@/lib/platform/releases/release-sql";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { finiteFloat } from "./schema";

export const RELEASE_ROLLUP_TABLE = "shield360_trace_release_1h";
export const RELEASE_VIEW_PREFIX = `${RELEASE_ROLLUP_TABLE}_mv`;
/** The look-back of the Releases page, and how far back the backfill rebuilds this table. */
export const RELEASE_BACKFILL_DAYS = 30;
/** A little longer than the look-back, so its first day is never half gone. */
export const RELEASE_ROLLUP_TTL_DAYS = 35;

/** An AI call, as the release reads count one (releases/sql.ts AI_CALL_WHERE). */
export const RELEASE_ROLLUP_WHERE = `${HAS_LLM_SPAN_SQL} AND ${EXCLUDE_CODING_AGENT_WHERE}`;
const IS_ERROR = "StatusCode IN ('Error', 'STATUS_CODE_ERROR')";
/** The cost measure; the reads use the table only when the trace mapping's cost is this key. */
export const RELEASE_ROLLUP_COST_KEY = "gen_ai.usage.cost";

export function releaseRollupDdl(name: string = RELEASE_ROLLUP_TABLE): string {
	return `CREATE TABLE IF NOT EXISTS ${name} (
    hour DateTime('UTC'),
    ServiceName LowCardinality(String),
    release LowCardinality(String),
    calls SimpleAggregateFunction(sum, UInt64),
    errors SimpleAggregateFunction(sum, UInt64),
    cost SimpleAggregateFunction(sum, Float64),
    first_seen SimpleAggregateFunction(min, DateTime64(9, 'UTC')),
    last_seen SimpleAggregateFunction(max, DateTime64(9, 'UTC')),
    revision SimpleAggregateFunction(max, String)
) ENGINE = AggregatingMergeTree
PARTITION BY toDate(hour)
ORDER BY (hour, ServiceName, release)
TTL hour + toIntervalDay(${RELEASE_ROLLUP_TTL_DAYS})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;
}

/** Spans to release rows. The view runs it over every inserted block; the backfill over one day (`where`). */
export function releaseFromSpansSelect(source: string, where = ""): string {
	return `SELECT
    toStartOfHour(Timestamp, 'UTC') AS hour,
    ServiceName,
    toString(${RELEASE_SQL}) AS release,
    count() AS calls,
    countIf(${IS_ERROR}) AS errors,
    sum(${finiteFloat(`SpanAttributes['${RELEASE_ROLLUP_COST_KEY}']`)}) AS cost,
    toDateTime64(min(Timestamp), 9, 'UTC') AS first_seen,
    toDateTime64(max(Timestamp), 9, 'UTC') AS last_seen,
    max(ResourceAttributes['vcs.ref.head.revision']) AS revision
FROM ${source}
WHERE ${RELEASE_ROLLUP_WHERE}${where ? ` AND ${where}` : ""}
GROUP BY hour, ServiceName, release`;
}

/** Named by a hash of what it computes, like the other views: a change replaces it and resets only its own target. */
export function releaseViewName(): string {
	const hash = createHash("sha256").update(releaseFromSpansSelect(OTEL_TABLES.traces)).digest("hex").slice(0, 10);
	return `${RELEASE_VIEW_PREFIX}_${hash}`;
}

export function createReleaseViewStatement(): string {
	return `CREATE MATERIALIZED VIEW IF NOT EXISTS ${releaseViewName()}
TO ${RELEASE_ROLLUP_TABLE}
AS ${releaseFromSpansSelect(OTEL_TABLES.traces)}`;
}

/** The release view rides on SHIELD360_TRACE_ROLLUP_VIEWS; SHIELD360_RELEASE_ROLLUP=off takes just it off. */
export function releaseRollupEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return (env.SHIELD360_RELEASE_ROLLUP || "").trim().toLowerCase() !== "off";
}
