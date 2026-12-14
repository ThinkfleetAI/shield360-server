// The OpenTelemetry tables, as the collector's ClickHouse exporter creates them.
//
// The bundled collector writes to one database and creates these tables there
// on first write. Every other tenant's database is written by the platform
// itself (see write.ts), so the platform has to create them — and it has to
// create exactly what the exporter would, because every trace, log and metric
// query in the product was written against the exporter's schema and must
// read a tenant's own database the same way it reads the platform's.
//
// These are the exporter's templates from opentelemetry-collector-contrib
// v0.142.0 (exporter/clickhouseexporter/internal/sqltemplates), the version
// the image bundles, with the TTL the collector config sets. `IF NOT EXISTS`
// throughout, so running them against a database the exporter already
// populated changes nothing.

/** Matches `ttl: 730h` in assets/otel-collector-config.yaml. */
export const OTEL_TTL_HOURS = 730;

export const OTEL_TABLES = {
	traces: "otel_traces",
	tracesTraceIdTs: "otel_traces_trace_id_ts",
	tracesTraceIdTsView: "otel_traces_trace_id_ts_mv",
	logs: "otel_logs",
	metricsGauge: "otel_metrics_gauge",
	metricsSum: "otel_metrics_sum",
	metricsHistogram: "otel_metrics_histogram",
	metricsExponentialHistogram: "otel_metrics_exponential_histogram",
	metricsSummary: "otel_metrics_summary",
} as const;

/** The tables a tenant database must have before it can receive telemetry. */
export const REQUIRED_OTEL_TABLES: readonly string[] = [
	OTEL_TABLES.traces,
	OTEL_TABLES.tracesTraceIdTs,
	OTEL_TABLES.logs,
	OTEL_TABLES.metricsGauge,
	OTEL_TABLES.metricsSum,
	OTEL_TABLES.metricsHistogram,
	OTEL_TABLES.metricsExponentialHistogram,
	OTEL_TABLES.metricsSummary,
];

const ATTRIBUTE_INDEXES = (column: string, prefix: string) => `
    INDEX idx_${prefix}_key mapKeys(${column}) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_${prefix}_value mapValues(${column}) TYPE bloom_filter(0.01) GRANULARITY 1`;

const EXEMPLARS = `
    Exemplars Nested (
        FilteredAttributes Map(LowCardinality(String), String),
        TimeUnix DateTime64(9),
        Value Float64,
        SpanId String,
        TraceId String
    ) CODEC(ZSTD(1))`;

const METRIC_HEAD = `
    ResourceAttributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    ResourceSchemaUrl String CODEC(ZSTD(1)),
    ScopeName String CODEC(ZSTD(1)),
    ScopeVersion String CODEC(ZSTD(1)),
    ScopeAttributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    ScopeDroppedAttrCount UInt32 CODEC(ZSTD(1)),
    ScopeSchemaUrl String CODEC(ZSTD(1)),
    ServiceName LowCardinality(String) CODEC(ZSTD(1)),
    MetricName String CODEC(ZSTD(1)),
    MetricDescription String CODEC(ZSTD(1)),
    MetricUnit String CODEC(ZSTD(1)),
    Attributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    StartTimeUnix DateTime64(9) CODEC(Delta, ZSTD(1)),
    TimeUnix DateTime64(9) CODEC(Delta, ZSTD(1)),`;

const METRIC_INDEXES = `${ATTRIBUTE_INDEXES("ResourceAttributes", "res_attr")},${ATTRIBUTE_INDEXES(
	"ScopeAttributes",
	"scope_attr"
)},${ATTRIBUTE_INDEXES("Attributes", "attr")}`;

const METRIC_TAIL = (ttlHours: number) => `
) ENGINE = MergeTree()
PARTITION BY toDate(TimeUnix)
ORDER BY (ServiceName, MetricName, Attributes, toUnixTimestamp64Nano(TimeUnix))
TTL toDateTime(TimeUnix) + toIntervalHour(${ttlHours})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;

function metricTable(name: string, columns: string, ttlHours: number): string {
	return `CREATE TABLE IF NOT EXISTS ${name} (${METRIC_HEAD}${columns},${METRIC_INDEXES}${METRIC_TAIL(
		ttlHours
	)}`;
}

/** DDL for every OpenTelemetry table, in an order that satisfies dependencies. */
export function otelTableQueries(ttlHours: number = OTEL_TTL_HOURS): string[] {
	const traces = `CREATE TABLE IF NOT EXISTS ${OTEL_TABLES.traces} (
    Timestamp DateTime64(9) CODEC(Delta, ZSTD(1)),
    TraceId String CODEC(ZSTD(1)),
    SpanId String CODEC(ZSTD(1)),
    ParentSpanId String CODEC(ZSTD(1)),
    TraceState String CODEC(ZSTD(1)),
    SpanName LowCardinality(String) CODEC(ZSTD(1)),
    SpanKind LowCardinality(String) CODEC(ZSTD(1)),
    ServiceName LowCardinality(String) CODEC(ZSTD(1)),
    ResourceAttributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    ScopeName String CODEC(ZSTD(1)),
    ScopeVersion String CODEC(ZSTD(1)),
    SpanAttributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    Duration UInt64 CODEC(ZSTD(1)),
    StatusCode LowCardinality(String) CODEC(ZSTD(1)),
    StatusMessage String CODEC(ZSTD(1)),
    Events Nested (
        Timestamp DateTime64(9),
        Name LowCardinality(String),
        Attributes Map(LowCardinality(String), String)
    ) CODEC(ZSTD(1)),
    Links Nested (
        TraceId String,
        SpanId String,
        TraceState String,
        Attributes Map(LowCardinality(String), String)
    ) CODEC(ZSTD(1)),
    INDEX idx_trace_id TraceId TYPE bloom_filter(0.001) GRANULARITY 1,${ATTRIBUTE_INDEXES(
		"ResourceAttributes",
		"res_attr"
	)},${ATTRIBUTE_INDEXES("SpanAttributes", "span_attr")},
    INDEX idx_duration Duration TYPE minmax GRANULARITY 1
) ENGINE = MergeTree()
PARTITION BY toDate(Timestamp)
ORDER BY (ServiceName, SpanName, toDateTime(Timestamp))
TTL toDateTime(Timestamp) + toIntervalHour(${ttlHours})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;

	const tracesTraceIdTs = `CREATE TABLE IF NOT EXISTS ${OTEL_TABLES.tracesTraceIdTs} (
    TraceId String CODEC(ZSTD(1)),
    Start DateTime CODEC(Delta, ZSTD(1)),
    End DateTime CODEC(Delta, ZSTD(1)),
    INDEX idx_trace_id TraceId TYPE bloom_filter(0.01) GRANULARITY 1
) ENGINE = MergeTree()
PARTITION BY toDate(Start)
ORDER BY (TraceId, Start)
TTL toDateTime(Start) + toIntervalHour(${ttlHours})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;

	const tracesTraceIdTsView = `CREATE MATERIALIZED VIEW IF NOT EXISTS ${OTEL_TABLES.tracesTraceIdTsView}
TO ${OTEL_TABLES.tracesTraceIdTs}
AS SELECT
    TraceId,
    min(Timestamp) AS Start,
    max(Timestamp) AS End
FROM ${OTEL_TABLES.traces}
WHERE TraceId != ''
GROUP BY TraceId`;

	const logs = `CREATE TABLE IF NOT EXISTS ${OTEL_TABLES.logs} (
    Timestamp DateTime64(9) CODEC(Delta(8), ZSTD(1)),
    TimestampTime DateTime DEFAULT toDateTime(Timestamp),
    TraceId String CODEC(ZSTD(1)),
    SpanId String CODEC(ZSTD(1)),
    TraceFlags UInt8,
    SeverityText LowCardinality(String) CODEC(ZSTD(1)),
    SeverityNumber UInt8,
    ServiceName LowCardinality(String) CODEC(ZSTD(1)),
    Body String CODEC(ZSTD(1)),
    ResourceSchemaUrl LowCardinality(String) CODEC(ZSTD(1)),
    ResourceAttributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    ScopeSchemaUrl LowCardinality(String) CODEC(ZSTD(1)),
    ScopeName String CODEC(ZSTD(1)),
    ScopeVersion LowCardinality(String) CODEC(ZSTD(1)),
    ScopeAttributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    LogAttributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    EventName String CODEC(ZSTD(1)),
    INDEX idx_trace_id TraceId TYPE bloom_filter(0.001) GRANULARITY 1,${ATTRIBUTE_INDEXES(
		"ResourceAttributes",
		"res_attr"
	)},${ATTRIBUTE_INDEXES("ScopeAttributes", "scope_attr")},${ATTRIBUTE_INDEXES(
		"LogAttributes",
		"log_attr"
	)},
    INDEX idx_body Body TYPE tokenbf_v1(32768, 3, 0) GRANULARITY 8
) ENGINE = MergeTree()
PARTITION BY toDate(TimestampTime)
PRIMARY KEY (ServiceName, TimestampTime)
ORDER BY (ServiceName, TimestampTime, Timestamp)
TTL TimestampTime + toIntervalHour(${ttlHours})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;

	const gauge = metricTable(
		OTEL_TABLES.metricsGauge,
		`
    Value Float64 CODEC(ZSTD(1)),
    Flags UInt32 CODEC(ZSTD(1)),${EXEMPLARS}`,
		ttlHours
	);

	const sum = metricTable(
		OTEL_TABLES.metricsSum,
		`
    Value Float64 CODEC(ZSTD(1)),
    Flags UInt32 CODEC(ZSTD(1)),${EXEMPLARS},
    AggregationTemporality Int32 CODEC(ZSTD(1)),
    IsMonotonic Boolean CODEC(Delta, ZSTD(1))`,
		ttlHours
	);

	const histogram = metricTable(
		OTEL_TABLES.metricsHistogram,
		`
    Count UInt64 CODEC(Delta, ZSTD(1)),
    Sum Float64 CODEC(ZSTD(1)),
    BucketCounts Array(UInt64) CODEC(ZSTD(1)),
    ExplicitBounds Array(Float64) CODEC(ZSTD(1)),${EXEMPLARS},
    Flags UInt32 CODEC(ZSTD(1)),
    Min Float64 CODEC(ZSTD(1)),
    Max Float64 CODEC(ZSTD(1)),
    AggregationTemporality Int32 CODEC(ZSTD(1))`,
		ttlHours
	);

	const exponentialHistogram = metricTable(
		OTEL_TABLES.metricsExponentialHistogram,
		`
    Count UInt64 CODEC(Delta, ZSTD(1)),
    Sum Float64 CODEC(ZSTD(1)),
    Scale Int32 CODEC(ZSTD(1)),
    ZeroCount UInt64 CODEC(ZSTD(1)),
    PositiveOffset Int32 CODEC(ZSTD(1)),
    PositiveBucketCounts Array(UInt64) CODEC(ZSTD(1)),
    NegativeOffset Int32 CODEC(ZSTD(1)),
    NegativeBucketCounts Array(UInt64) CODEC(ZSTD(1)),${EXEMPLARS},
    Flags UInt32 CODEC(ZSTD(1)),
    Min Float64 CODEC(ZSTD(1)),
    Max Float64 CODEC(ZSTD(1)),
    AggregationTemporality Int32 CODEC(ZSTD(1))`,
		ttlHours
	);

	const summary = metricTable(
		OTEL_TABLES.metricsSummary,
		`
    Count UInt64 CODEC(Delta, ZSTD(1)),
    Sum Float64 CODEC(ZSTD(1)),
    ValueAtQuantiles Nested (
        Quantile Float64,
        Value Float64
    ) CODEC(ZSTD(1)),
    Flags UInt32 CODEC(ZSTD(1))`,
		ttlHours
	);

	return [
		traces,
		tracesTraceIdTs,
		tracesTraceIdTsView,
		logs,
		gauge,
		sum,
		histogram,
		exponentialHistogram,
		summary,
	];
}
