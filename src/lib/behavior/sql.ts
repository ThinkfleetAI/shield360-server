import { LOG_LEVEL_SQL } from "@/lib/platform/logs/severity";
import { LOG_ENTITY } from "@/lib/platform/logs/entity";
import { DEFAULT_LOGS_TABLE, DEFAULT_TRACES_TABLE } from "@/lib/platform/clickhouse/endpoint";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { RELEASE_SQL } from "@/lib/platform/releases/sql";
import { finiteFloat } from "@/lib/platform/telemetry/trace-rollups/schema";
import { BUCKET_MINUTES } from "@/lib/behavior/shared";
import { RELEASE_SIGNAL, SERIES_TABLE, TEMPLATES_TABLE, TICK_SIGNAL } from "@/lib/behavior/schema";

// SHIELD: behavior engine — every query the job runs. Fixed SQL with bound
// parameters ({name:Type}); nothing a person typed is interpolated. Each read
// of raw data is held to the run's window (at most MAX_CATCHUP_BUCKETS
// buckets, an hour) and a row limit; the window is what keeps the read off a
// full scan (otel_traces and otel_logs are partitioned by day, and the read
// stops at max_rows_to_read either way). Baselines read only the engine's own
// compact series, never the raw tables.

export type Sql = { sql: string; params: Record<string, unknown> };

export const SQL_LIMITS = {
	/** App rows per bucket the span and log reads return; the busiest apps win. */
	entitiesPerBucket: 200,
	/** Error-level log bodies sampled from the latest bucket for templates. */
	logSamples: 1000,
	/** Series a history read returns. */
	historySeries: 4000,
	/** Releases remembered per read. */
	releases: 2000,
	/** How far back a new IAST finding is checked against (it is new when no earlier report exists). */
	iastLookbackDays: 30,
} as const;

// SHIELD: detections from logs — LOG_ENTITY moved to lib/platform/logs/entity.ts, shared with the detection signal.
export { LOG_ENTITY };
/** Whether a record came from a system-logs agent rather than an SDK. */
const SYSTEM_LOG = `ResourceAttributes['log.source'] != ''`;

/** A record at ERROR or above: the log explorer's own reading of severity. */
const ERROR_LOG = `(${LOG_LEVEL_SQL}) IN ('error', 'fatal')`;

const BUCKET = (column: string) => `toUnixTimestamp(toStartOfInterval(${column}, INTERVAL ${BUCKET_MINUTES} MINUTE, 'UTC'))`;
const ERROR_STATUS = `StatusCode IN ('Error', 'STATUS_CODE_ERROR', 'ERROR')`;
/** A request: a trace's root span, or a span the service received (server kind). */
const REQUEST = `(ParentSpanId = '' OR SpanKind IN ('SPAN_KIND_SERVER', 'Server'))`;

type Window = { from: number; to: number };

/** Requests, errors, latency, AI tokens and spend, and releases, per bucket and app. */
export function spansQuery(window: Window, buckets: number): Sql {
	return {
		sql: `SELECT
	${BUCKET("Timestamp")} AS bucket,
	ServiceName AS entity,
	countIf(${REQUEST}) AS requests,
	countIf(${REQUEST} AND ${ERROR_STATUS}) AS errors,
	quantilesIf(0.5, 0.95)(Duration, ${REQUEST}) AS latency_ns,
	sum(${finiteFloat("SpanAttributes['gen_ai.usage.total_tokens']")}) AS tokens,
	sum(${finiteFloat("SpanAttributes['gen_ai.usage.cost']")}) AS cost,
	groupUniqArray(5)(${RELEASE_SQL}) AS releases
FROM ${DEFAULT_TRACES_TABLE}
WHERE Timestamp >= fromUnixTimestamp64Milli({from:Int64}) AND Timestamp < fromUnixTimestamp64Milli({to:Int64})
GROUP BY bucket, entity
ORDER BY bucket, requests DESC
LIMIT ${SQL_LIMITS.entitiesPerBucket} BY bucket
LIMIT {limit:UInt32}`,
		params: { from: window.from, to: window.to, limit: SQL_LIMITS.entitiesPerBucket * buckets },
	};
}

/** Log records and error-level records per bucket and app, host or workload. */
export function logCountsQuery(window: Window, buckets: number): Sql {
	return {
		sql: `SELECT
	${BUCKET("TimestampTime")} AS bucket,
	${LOG_ENTITY} AS entity,
	count() AS total,
	countIf(${ERROR_LOG}) AS errors,
	max(${SYSTEM_LOG}) AS system
FROM ${DEFAULT_LOGS_TABLE}
WHERE TimestampTime >= toDateTime({from:UInt32}) AND TimestampTime < toDateTime({to:UInt32})
GROUP BY bucket, entity
ORDER BY bucket, total DESC
LIMIT ${SQL_LIMITS.entitiesPerBucket} BY bucket
LIMIT {limit:UInt32}`,
		params: { from: Math.floor(window.from / 1000), to: Math.floor(window.to / 1000), limit: SQL_LIMITS.entitiesPerBucket * buckets },
	};
}

/**
 * A sample of error-level log bodies from one bucket, cut short: normalised in
 * memory, never stored. Per app, host or workload (LOG_ENTITY), so a new error
 * pattern on a node or in a container is found like one in an app.
 */
export function logSamplesQuery(window: Window): Sql {
	return {
		sql: `SELECT ${LOG_ENTITY} AS entity, substring(Body, 1, 512) AS body
FROM ${DEFAULT_LOGS_TABLE}
WHERE TimestampTime >= toDateTime({from:UInt32}) AND TimestampTime < toDateTime({to:UInt32}) AND ${ERROR_LOG}
LIMIT {limit:UInt32}`,
		params: { from: Math.floor(window.from / 1000), to: Math.floor(window.to / 1000), limit: SQL_LIMITS.logSamples },
	};
}

/** Runtime protection events per bucket, app and attack type. */
export function raspQuery(tenantId: string, window: Window, buckets: number): Sql {
	return {
		sql: `SELECT ${BUCKET("occurred_at")} AS bucket, app AS entity, attack AS dimension, sum(greatest(count, 1)) AS events
FROM ${COLLECTOR_TABLES.raspEvents} FINAL
WHERE ${tenantPredicate(tenantId)} AND occurred_at >= fromUnixTimestamp64Milli({from:Int64}) AND occurred_at < fromUnixTimestamp64Milli({to:Int64})
GROUP BY bucket, entity, dimension
ORDER BY bucket, events DESC
LIMIT {limit:UInt32}`,
		params: { from: window.from, to: window.to, limit: SQL_LIMITS.entitiesPerBucket * buckets },
	};
}

/**
 * IAST findings first reported inside the window, per bucket and app: the
 * fingerprints reported in the window whose earliest report (within the
 * lookback) falls inside it. The table is ordered by fingerprint, so the
 * second read is a set of point lookups.
 */
export function iastQuery(tenantId: string, window: Window): Sql {
	const tenant = tenantPredicate(tenantId);
	return {
		sql: `SELECT ${BUCKET("first")} AS bucket, app AS entity, count() AS findings
FROM (
	SELECT app, fingerprint, min(occurred_at) AS first
	FROM ${COLLECTOR_TABLES.raspVulnerabilities}
	WHERE ${tenant}
		AND occurred_at >= fromUnixTimestamp64Milli({from:Int64}) - INTERVAL ${SQL_LIMITS.iastLookbackDays} DAY
		AND fingerprint IN (
			SELECT fingerprint FROM ${COLLECTOR_TABLES.raspVulnerabilities}
			WHERE ${tenant} AND occurred_at >= fromUnixTimestamp64Milli({from:Int64}) AND occurred_at < fromUnixTimestamp64Milli({to:Int64})
			LIMIT 1000
		)
	GROUP BY app, fingerprint
)
WHERE first >= fromUnixTimestamp64Milli({from:Int64}) AND first < fromUnixTimestamp64Milli({to:Int64})
GROUP BY bucket, entity
LIMIT 1000`,
		params: { from: window.from, to: window.to },
	};
}

// ------------------------------------------------------- the engine's own tables

/** The last bucket the engine processed for this tenant (within a day), or 0. */
export function lastTickQuery(now: number): Sql {
	return {
		sql: `SELECT toUnixTimestamp(max(bucket_start)) AS last FROM ${SERIES_TABLE}
WHERE signal = '${TICK_SIGNAL}' AND entity = '' AND dimension = '' AND bucket_start >= toDateTime({since:UInt32})`,
		params: { since: Math.floor((now - 24 * 60 * 60_000) / 1000) },
	};
}

/**
 * The history the baselines need for the buckets being judged: every bucket
 * of the last 24 hours, and the same hours of day over the seasonal window.
 * A few hundred points per series, every app (an app gone silent must still
 * be judged, as a drop), at most SQL_LIMITS.historySeries series. Processed
 * buckets (`_tick`) come with it.
 */
export function historyQuery(input: { since: number; until: number; recentFrom: number; hours: number[]; signals: string[] }): Sql {
	return {
		sql: `SELECT signal, entity, dimension, groupArray((toUnixTimestamp(bucket_start), value)) AS points
FROM ${SERIES_TABLE} FINAL
WHERE bucket_start >= toDateTime({since:UInt32}) AND bucket_start < toDateTime({until:UInt32})
	AND (signal IN {signals:Array(String)} OR (signal = '${TICK_SIGNAL}' AND entity = ''))
	AND (bucket_start >= toDateTime({recent:UInt32}) OR toHour(bucket_start) IN {hours:Array(UInt8)})
GROUP BY signal, entity, dimension
LIMIT {limit:UInt32}`,
		params: {
			since: Math.floor(input.since / 1000),
			until: Math.floor(input.until / 1000),
			recent: Math.floor(input.recentFrom / 1000),
			hours: input.hours,
			signals: input.signals,
			limit: SQL_LIMITS.historySeries,
		},
	};
}

/** Each release each app reported over the last week, with the bucket it first appeared in. */
export function releasesQuery(now: number): Sql {
	return {
		sql: `SELECT entity, dimension AS release, toUnixTimestamp(min(bucket_start)) AS first
FROM ${SERIES_TABLE}
WHERE signal = '${RELEASE_SIGNAL}' AND bucket_start >= toDateTime({since:UInt32})
GROUP BY entity, dimension
LIMIT ${SQL_LIMITS.releases}`,
		params: { since: Math.floor((now - 7 * 24 * 60 * 60_000) / 1000) },
	};
}

/** Which of these templates are known, and since when each app has had templates at all. */
export function knownTemplatesQuery(hashes: string[], entities: string[]): Sql {
	return {
		sql: `SELECT entity, template_hash AS hash, toUnixTimestamp(first_seen) AS first_seen, toUnixTimestamp(last_seen) AS last_seen, 0 AS oldest
FROM ${TEMPLATES_TABLE} FINAL
WHERE template_hash IN {hashes:Array(String)}
UNION ALL
SELECT entity, '' AS hash, 0 AS first_seen, 0 AS last_seen, toUnixTimestamp(min(first_seen)) AS oldest
FROM ${TEMPLATES_TABLE}
WHERE entity IN {entities:Array(String)}
GROUP BY entity`,
		params: { hashes, entities },
	};
}
