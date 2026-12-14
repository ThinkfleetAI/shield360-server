// SHIELD: behavior engine — the two compact tables it keeps in each tenant's
// own ClickHouse database. Created by the tenant migration
// (clickhouse/migrations/create-behavior-tables-migration.ts); every statement
// is CREATE ... IF NOT EXISTS and reads nothing.
//
//   shield360_behavior_series         one row per 10-minute bucket, app, signal
//                                     and dimension: the value the engine
//                                     measured. Baselines are computed from it
//                                     (a few hundred points per series), never
//                                     from raw spans or logs. Two internal
//                                     signals: `_tick` marks a bucket as
//                                     processed (so a silent app reads as zero,
//                                     not unknown) and `_release` records each
//                                     release an app reported (deploys).
//   shield360_behavior_log_templates  each masked log template an app has
//                                     produced, with when it was first and last
//                                     seen. Never a raw log body.
//
// Both are ReplacingMergeTree: a bucket written twice (a retried run) keeps
// one row. Kept 35 days: four weeks of seasonality and a margin.

export const SERIES_TABLE = "shield360_behavior_series";
export const TEMPLATES_TABLE = "shield360_behavior_log_templates";
export const BEHAVIOR_TTL_DAYS = 35;

export const TICK_SIGNAL = "_tick";
export const RELEASE_SIGNAL = "_release";

export const SERIES_DDL = `CREATE TABLE IF NOT EXISTS ${SERIES_TABLE} (
    bucket_start DateTime('UTC'),
    signal LowCardinality(String),
    entity LowCardinality(String),
    dimension String DEFAULT '',
    value Float64,
    updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at)
PARTITION BY toYYYYMM(bucket_start)
ORDER BY (signal, entity, dimension, bucket_start)
TTL bucket_start + toIntervalDay(${BEHAVIOR_TTL_DAYS})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;

export const TEMPLATES_DDL = `CREATE TABLE IF NOT EXISTS ${TEMPLATES_TABLE} (
    entity LowCardinality(String),
    template_hash String,
    template String,
    first_seen DateTime('UTC'),
    last_seen DateTime('UTC'),
    updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (entity, template_hash)
TTL last_seen + toIntervalDay(${BEHAVIOR_TTL_DAYS})`;
