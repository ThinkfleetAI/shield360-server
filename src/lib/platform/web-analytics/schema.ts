import { WA_TTL_DAYS } from "./shared";

// SHIELD: web analytics — the three tables it keeps in each tenant's own
// ClickHouse database, beside otel_traces. Created by the tenant migration
// (clickhouse/migrations/create-web-analytics-tables-migration.ts): metadata
// only, nothing existing is read. Only the browser ingest writes to them, so
// an environment that sends no browser data has three empty tables.
//
//   shield360_web_page_views      one row per page view and record: `start`
//                                 from the page load or route change (with
//                                 the referrer and UTM of a page load), `view`
//                                 from the browser.page_view summary (engaged
//                                 time, scroll depth, sections). A summary
//                                 repeats with running totals when a hidden
//                                 tab comes back; ReplacingMergeTree keeps the
//                                 last (reported_at), and reads take argMax.
//   shield360_web_identity_links  identifier pairs seen on one page view, both
//                                 directions, with how sure the link is and
//                                 when it was first and last seen.
//   shield360_web_page_daily      page views and visitors per day and page,
//                                 filled on insert from `start` rows (one per
//                                 page view), for the daily trend over long
//                                 ranges without reading page views.
//
// Every row names its database config and project (the AGENTS.md hierarchy),
// the first columns of every sort key; every read filters both.

export const PAGE_VIEWS_TABLE = "shield360_web_page_views";
export const IDENTITY_LINKS_TABLE = "shield360_web_identity_links";
export const PAGE_DAILY_TABLE = "shield360_web_page_daily";
export const PAGE_DAILY_VIEW = "shield360_web_page_daily_mv";

export const PAGE_VIEWS_DDL = `CREATE TABLE IF NOT EXISTS ${PAGE_VIEWS_TABLE} (
    database_config_id LowCardinality(String),
    project_id LowCardinality(String),
    started_at DateTime64(3, 'UTC'),
    page_view_id String,
    record LowCardinality(String),
    session_id String,
    visitor_id Nullable(String),
    browser_fp Nullable(String),
    edge_fp Nullable(String),
    edge_sid Nullable(String),
    client_ip String DEFAULT '',
    client_network String DEFAULT '',
    country LowCardinality(String) DEFAULT '',
    device LowCardinality(String) DEFAULT '',
    browser LowCardinality(String) DEFAULT '',
    os LowCardinality(String) DEFAULT '',
    service LowCardinality(String) DEFAULT '',
    path String,
    view_kind LowCardinality(String) DEFAULT '',
    referrer_origin String DEFAULT '',
    utm_source String DEFAULT '',
    utm_medium String DEFAULT '',
    utm_campaign String DEFAULT '',
    utm_term String DEFAULT '',
    utm_content String DEFAULT '',
    engaged_ms UInt32 DEFAULT 0,
    scroll_depth UInt8 DEFAULT 0,
    sections String DEFAULT '',
    sections_viewed UInt8 DEFAULT 0,
    consent UInt8 DEFAULT 0,
    consent_source LowCardinality(String) DEFAULT '',
    reported_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(reported_at)
PARTITION BY toYYYYMM(started_at)
ORDER BY (database_config_id, project_id, toDate(started_at), page_view_id, record)
TTL toDateTime(started_at) + toIntervalDay(${WA_TTL_DAYS})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;

export const IDENTITY_LINKS_DDL = `CREATE TABLE IF NOT EXISTS ${IDENTITY_LINKS_TABLE} (
    database_config_id LowCardinality(String),
    project_id LowCardinality(String),
    day Date,
    a_kind LowCardinality(String),
    a_value String,
    b_kind LowCardinality(String),
    b_value String,
    confidence LowCardinality(String),
    first_seen SimpleAggregateFunction(min, DateTime64(3, 'UTC')),
    last_seen SimpleAggregateFunction(max, DateTime64(3, 'UTC')),
    hits SimpleAggregateFunction(sum, UInt64)
) ENGINE = AggregatingMergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (database_config_id, project_id, a_kind, a_value, b_kind, b_value, confidence, day)
TTL day + toIntervalDay(${WA_TTL_DAYS})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;

export const PAGE_DAILY_DDL = `CREATE TABLE IF NOT EXISTS ${PAGE_DAILY_TABLE} (
    database_config_id LowCardinality(String),
    project_id LowCardinality(String),
    day Date,
    path String,
    views AggregateFunction(uniq, String),
    visitors AggregateFunction(uniq, String)
) ENGINE = AggregatingMergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (database_config_id, project_id, day, path)
TTL day + toIntervalDay(${WA_TTL_DAYS})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;

/** A visitor: the visitor id when consented, else the session. */
export const VISITOR_KEY = "if(ifNull(visitor_id, '') != '', concat('v:', assumeNotNull(visitor_id)), concat('s:', session_id))";

export const PAGE_DAILY_VIEW_DDL = `CREATE MATERIALIZED VIEW IF NOT EXISTS ${PAGE_DAILY_VIEW}
TO ${PAGE_DAILY_TABLE}
AS SELECT database_config_id, project_id, toDate(started_at) AS day, path,
    uniqState(page_view_id) AS views, uniqState(${VISITOR_KEY}) AS visitors
FROM ${PAGE_VIEWS_TABLE}
WHERE record = 'start'
GROUP BY database_config_id, project_id, day, path`;

export const WEB_ANALYTICS_DDL = [PAGE_VIEWS_DDL, IDENTITY_LINKS_DDL, PAGE_DAILY_DDL, PAGE_DAILY_VIEW_DDL];
