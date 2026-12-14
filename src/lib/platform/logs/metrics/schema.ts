// SHIELD: log-based metrics — the points table in each tenant's own ClickHouse
// database. Created by the tenant migration
// (clickhouse/migrations/create-log-metric-points-migration.ts); the statement
// is CREATE ... IF NOT EXISTS and reads nothing.
//
// One row per metric, bucket and group. ReplacingMergeTree on updated_at: the
// last few buckets are computed again on each run so late logs are counted,
// and the newest row wins. Read with FINAL. Dashboards query it by `metric`
// (the key people chose); the alert rule and the platform by `metric_id`.
// Holds counts, numbers and group values, never log text.

export const LOG_METRIC_POINTS_TABLE = "shield360_log_metric_points";
export const LOG_METRIC_TTL_DAYS = 90;

export const LOG_METRIC_POINTS_DDL = `CREATE TABLE IF NOT EXISTS ${LOG_METRIC_POINTS_TABLE} (
    metric_id String,
    metric LowCardinality(String),
    bucket_start DateTime('UTC'),
    group_key String DEFAULT '',
    labels Map(LowCardinality(String), String),
    value Float64,
    samples UInt64,
    updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at)
PARTITION BY toYYYYMM(bucket_start)
ORDER BY (metric_id, bucket_start, group_key)
TTL bucket_start + toIntervalDay(${LOG_METRIC_TTL_DAYS})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;
