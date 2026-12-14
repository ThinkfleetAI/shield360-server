/**
 * Pluggable telemetry source contract (CE).
 *
 * Raw-telemetry reads that have been wired through the adapter layer use a
 * `DataSourceAdapter`. ClickHouse is the reference/default implementation.
 * Atomic vendor adapters (Datadog, Tempo, Loki, Mimir, New Relic, Jaeger,
 * VictoriaLogs, VictoriaMetrics) are registered in CE via `bootstrap.ts`.
 *
 * The normalized adapter methods below model portable telemetry reads.
 * Derived/app data (evals, agent summaries, dashboards metadata, controller,
 * vault, rules, prompts) remains in Shield360's ClickHouse app store, but all of
 * its read-only SQL is executed through the shared OpenPlait runtime boundary.
 */

/** The three telemetry signals Shield360 reads. */
export type Signal = "traces" | "logs" | "metrics" | "intelligence";

/** A normalized time range. `start`/`end` are absolute instants. */
export interface QueryTimeRange {
	start: Date;
	end: Date;
}

/**
 * A normalized span, vendor-agnostic. Attribute maps use OTel semantic
 * convention keys (e.g. `gen_ai.operation.name`) exactly as the product's
 * `TraceMapping` expects, so surfaces never assume ClickHouse `Map` columns.
 */
export interface NormalizedSpan {
	traceId: string;
	spanId: string;
	parentSpanId: string;
	name: string;
	serviceName: string;
	/** ISO-8601 timestamp string. */
	timestamp: string;
	/** Span duration in nanoseconds (OTel canonical unit). */
	durationNs: number;
	statusCode: string;
	statusMessage?: string;
	spanKind?: string;
	spanAttributes: Record<string, string>;
	resourceAttributes: Record<string, string>;
	events?: NormalizedSpanEvent[];
	/** Optional pre-resolved cost (USD) applied by cost overlay / vendor. */
	cost?: number;
	/**
	 * Trace-level stats already known to the lister (Jaeger has the tree in
	 * hand). Absent on search summaries such as Tempo, which do not download
	 * child spans for the list.
	 */
	traceSummary?: {
		spanCount: number;
		errorCount: number;
		/** End-to-end nanoseconds from the earliest start to the latest end. */
		durationNs?: number;
		/** ISO start of the earliest span. */
		start?: string;
		/** Set when any span in the tree is an error. */
		statusCode?: string;
	};
	/** Stuck-tool loop on this trace/session, attached by the traces facade. */
	agentLoop?: {
		toolName: string;
		count: number;
		wastedTokens: number;
		wastedCost: number;
	};
}

/** SHIELD: what a paged trace-hierarchy read asks for. */
export interface TraceHierarchyPageOptions {
	/** The span the view opened on; picks the default page. */
	spanId?: string;
	/** First span (in Timestamp, SpanId order) of the page; overrides spanId. */
	offset?: number;
	/** Spans per page. */
	limit: number;
}

/** SHIELD: one page of a trace, plus the ancestors its spans hang from. */
export interface TraceHierarchyPage {
	/** The page's spans followed by any ancestors found outside the page. */
	spans: NormalizedSpan[];
	/** Spans in the whole trace. */
	total: number;
	offset: number;
	limit: number;
	/** How many of `spans` belong to the page itself. */
	pageSpans: number;
	/** Whether the requested span is in the trace at all. */
	selectedFound: boolean;
	/** Earliest and latest span start in the trace (ISO-8601). */
	firstTimestamp?: string;
	lastTimestamp?: string;
}

/** SHIELD: bounds for a coding-session expansion read. */
export interface SessionSpansOptions {
	start?: Date;
	end?: Date;
	/** Leave out spans of this trace (the caller already has them). */
	excludeTraceId?: string;
	limit?: number;
}

export interface NormalizedSpanEvent {
	name: string;
	/** ISO-8601 timestamp string. */
	timestamp?: string;
	attributes: Record<string, string>;
}

/** A normalized log record. */
export interface NormalizedLog {
	/**
	 * The id the source itself identifies this row by, when it has one.
	 *
	 * ClickHouse rows have a `cityHash64` id that the detail lookup can match
	 * exactly; sources that have no such id leave this unset and the facade
	 * synthesizes one. Dropping it here is what used to make every log detail
	 * open empty: the list handed out a synthesized id and the lookup could
	 * only resolve a ClickHouse one.
	 */
	sourceRowId?: string;
	timestamp: string;
	traceId?: string;
	spanId?: string;
	severityText?: string;
	severityNumber?: number;
	body: string;
	serviceName?: string;
	logAttributes: Record<string, string>;
	resourceAttributes: Record<string, string>;
	scopeAttributes?: Record<string, string>;
	/** SHIELD: log stream — this line's position, when the source can continue from it. */
	streamCursor?: string;
}

/** A single metric data point. */
export interface NormalizedMetricPoint {
	metricName: string;
	description?: string;
	unit?: string;
	serviceName?: string;
	/** ISO-8601 timestamp string. */
	timestamp: string;
	value: number;
	attributes: Record<string, string>;
	resourceAttributes: Record<string, string>;
}

/** Attribute scope for a filter/selector condition. */
export type AttributeScope = "span" | "resource" | "log" | "metric";

/** Comparison operators supported by normalized filters. */
export type FilterOp =
	| "exists"
	| "notExists"
	| "eq"
	| "neq"
	| "in"
	| "notIn"
	| "gt"
	| "gte"
	| "lt"
	| "lte"
	| "contains";

/**
 * A normalized attribute predicate. `target: "spanName"` matches on the span
 * name (or metric name for the metrics signal) rather than an attribute map.
 */
export interface NormalizedFilter {
	target: "attribute" | "spanName" | "status" | "duration";
	scope?: AttributeScope;
	key?: string;
	op: FilterOp;
	value?: string | string[] | number;
}

/** Aggregation functions the query layer can request. */
export type AggregationFn =
	| "count"
	| "sum"
	| "avg"
	| "min"
	| "max"
	| "p50"
	| "p90"
	| "p95"
	| "p99"
	| "cardinality";

export interface Aggregation {
	fn: AggregationFn;
	/** Attribute/field to aggregate; omit for count. */
	field?: string;
	/** Result column alias. */
	as?: string;
}

export interface QuerySort {
	field: string;
	direction: "asc" | "desc";
}

/**
 * A vendor-agnostic query. Adapters translate this into their native query
 * language (ClickHouse SQL, TraceQL, PromQL, NRQL, Datadog query, etc.).
 */
export interface Shield360Query {
	signal: Signal;
	timeRange: QueryTimeRange;
	filters?: NormalizedFilter[];
	groupBy?: string[];
	aggregations?: Aggregation[];
	sort?: QuerySort[];
	limit?: number;
	offset?: number;
	/**
	 * SHIELD: keyset position for the next page of a newest-first span list.
	 * Adapters that cannot use it fall back to `offset`, which is always sent.
	 */
	cursor?: { ts: string; spanId: string } | null;
	/** SHIELD: log stream — continue a log list strictly before or after this line. Adapters without it ignore it. */
	logCursor?: import("@/lib/platform/logs/stream").LogStreamPosition | null;
	logDirection?: import("@/lib/platform/logs/stream").LogStreamDirection;
	/**
	 * SHIELD: the caller's request signal (MetricParams.signal). Adapters that
	 * hold a connection open for the query close it when this aborts.
	 */
	abortSignal?: AbortSignal;
	/**
	 * When true, the adapter MUST push the AI-only selector down to the vendor
	 * so only AI-relevant telemetry is returned. Defaults to true for the
	 * intelligence surfaces.
	 */
	aiSelector?: boolean;
	/**
	 * In-process filter on listed spans (truncation, refusal, empty completion,
	 * silent model swap). ClickHouse evaluates this in SQL; other trace
	 * adapters sample full traces and apply the same classifier.
	 */
	generationHealth?: import("@/lib/platform/generation-health/classify").GenerationHealthChip[];
	/** When true, keep traces that contain a stuck-tool loop. */
	agentLoop?: boolean;
	/**
	 * SHIELD: shared filter bar — field/operator/values clauses. ClickHouse
	 * compiles them to bound predicates; adapters without them ignore them.
	 */
	filterClauses?: import("@/lib/platform/filter-query/model").FilterClause[];
	/**
	 * Optional time-bucket size for time-series requests, e.g. "1m", "1h".
	 * Adapters map this to their native bucketing.
	 */
	interval?: string;
	/** SHIELD: the IANA zone time buckets are made in; UTC when unset. */
	timezone?: string;
	/**
	 * Target maximum number of data points for a series (Grafana `maxDataPoints`,
	 * typically the panel pixel width). Adapters compute a step of
	 * `max((end-start)/maxDataPoints, minInterval)` so a wide time range never
	 * returns more points than the surface can render. When unset, adapters use a
	 * sensible default.
	 */
	maxDataPoints?: number;
}

/** A normalized columnar result. */
export interface DataFrame<TRow = unknown> {
	fields: DataFrameField[];
	rows: TRow[];
	meta?: DataFrameMeta;
}

export interface DataFrameField {
	name: string;
	type: "string" | "number" | "boolean" | "time" | "map" | "json";
}

export interface DataFrameMeta {
	/** True when the vendor truncated results (hit a row/scan cap). */
	truncated?: boolean;
	/** Estimated vendor query cost/credits where the vendor reports it. */
	vendorCost?: number;
	/** Capabilities that were degraded/emulated for this query. */
	degraded?: string[];
	/** Adapter query latency in ms (for query observability). */
	latencyMs?: number;
	/** Number of rows scanned/returned by the vendor where reported. */
	rowsScanned?: number;
	/** SHIELD: keyset position that continues after this page, when there is one. */
	nextCursor?: { ts: string; spanId: string } | null;
	/**
	 * How the result was produced for UI freshness badges:
	 * live (vendor native), sampled (L1), accelerated (L2 rollup/cache).
	 */
	freshness?: "live" | "sampled" | "accelerated";
}

/**
 * Declares what a source can and cannot do. Surfaces read this to render
 * first-class "not supported by this data source" states instead of failing.
 */
export interface SourceCapabilities {
	/** Which signals this source can serve. */
	signals: Signal[];
	/** Can reconstruct a full parent/child trace tree. */
	traceTree: boolean;
	/** Exposes OTel span events (prompt/completion payloads). */
	spanEvents: boolean;
	/** Supports server-side aggregation (group by + aggregate fns). */
	serverAggregation: boolean;
	/** Supports mutating stored spans (e.g. in-place cost backfill). */
	spanMutation: boolean;
	/** Can enumerate distinct attribute values / attribute keys. */
	distinctValues: boolean;
	/** Can stitch coding-agent sessions across multiple trace ids. */
	crossTraceSession: boolean;
	/** Max lookback window in milliseconds, if the vendor caps it. */
	maxLookbackMs?: number;
	/** Maximum duration of one query window in milliseconds, if capped. */
	maxTimeRangeMs?: number;
	/**
	 * SHIELD: how long the source keeps raw rows, in milliseconds, when it
	 * deletes them (a ClickHouse TTL). Nothing older exists, so a query window
	 * reaching further back only shows the retained part; surfaces say so.
	 */
	retentionMs?: number;
	/** Whether raw vendor-native query strings are supported (CH only). */
	rawQuery: boolean;
}

/**
 * Correlation keys a source type can expose so cross-signal joins (traces to
 * logs, agent snapshots to tool-definition logs, etc.) are possible with data
 * living in a *different* source. Grafana calls this "trace-to-logs"/derived
 * fields; Shield360 declares it up front so surfaces degrade honestly.
 */
export type CorrelationKey = "traceId" | "spanId" | "service" | "session";

/** How a source type participates in cross-signal correlation. */
export interface SourceCorrelation {
	/**
	 * True when the source exposes at least one correlation key that lets its
	 * data be joined with another signal living in a different source. Built-in
	 * ClickHouse is fully correlatable; metrics-only backends usually are not.
	 */
	crossSignal: boolean;
	/** The correlation keys this source type reliably carries. */
	keys: CorrelationKey[];
}

/** Grouping for a source config field: connection settings vs secrets. */
export type FieldGroup = "settings" | "credentials";

/**
 * A single self-describing config field for a source type's add/edit form.
 * Adapters declare their own fields in `describe()` so the shared form needs
 * no per-vendor knowledge (Grafana-style plugin config schema).
 */
export interface FieldDef {
	key: string;
	label: string;
	/** "vault-key": the name of a Vault entry, picked from a list of the tenant's entries. */
	kind: "text" | "password" | "url" | "switch" | "select" | "vault-key";
	group: FieldGroup;
	placeholder?: string;
	/** Optional help text shown under the control. */
	description?: string;
	options?: { value: string; label: string }[];
	defaultValue?: string | boolean;
	/** Render this field only when another form field has the given value. */
	visibleWhen?: { key: string; value: string | boolean };
}

/**
 * How a source type authenticates. Used only for presentation hints (e.g. the
 * HTTP 401 troubleshooting nudge); the actual auth wiring lives in the adapter.
 */
export type AuthStyle = "none" | "http" | "api-key" | "custom";

/**
 * Static, type-level description of a source type (Grafana-style plugin
 * descriptor). Unlike `SourceCapabilities`, which is resolved per configured
 * instance, this is the maximal profile the *type* supports and is used to
 * populate source pickers, validate configured signals, and reason about
 * correlation before any instance exists.
 */
export interface SourceTypeDescriptor {
	/** Source type key, e.g. "clickhouse", "tempo". */
	type: string;
	/** Human-readable name for source pickers. */
	displayName: string;
	/** Short explanation shown in connector catalogs and configuration forms. */
	description?: string;
	/** Reserved for private/internal connector implementations. */
	internal?: boolean;
	/** Local icon path used by connector pickers. */
	icon?: string;
	/** Maximal set of signals a source of this type can serve. */
	declaredSignals: Signal[];
	/** Maximal capability profile for the type (signals declared separately). */
	capabilities: Omit<SourceCapabilities, "signals">;
	/** Cross-signal correlation profile for the type. */
	correlation: SourceCorrelation;
	/**
	 * Self-describing config schema for the add/edit form. The single source of
	 * truth for what a source of this type needs — the shared form renders these
	 * directly, so a new type needs zero UI edits.
	 */
	configFields: FieldDef[];
	/** How this type authenticates (presentation hints only). */
	authStyle?: AuthStyle;
	/** Optional resolved help text shown under the credentials section. */
	authHelp?: string;
	/** Optional documentation URL for connecting this source type. */
	docsUrl?: string;
}

/** Result of a health check against a configured source. */
export interface HealthCheckResult {
	ok: boolean;
	message?: string;
	latencyMs?: number;
}

/** Result of validating that a source actually carries AI telemetry. */
export interface AISignalValidation {
	ok: boolean;
	/** Sampled span count matching the AI selector in the probe window. */
	sampleCount: number;
	/** Missing-but-recommended attributes found absent during the probe. */
	missingAttributes: string[];
	message?: string;
	/**
	 * False when the source type cannot validate AI spans (e.g. Loki/Mimir).
	 * Connectivity can still be confirmed via healthCheck alone.
	 */
	supported?: boolean;
}

/** A discovered service/workload row used by agent materialization. */
export interface DiscoveredService {
	serviceName: string;
	environment: string;
	clusterId: string;
	workloadKey?: string;
	sdkName?: string;
	sdkLanguage?: string;
	sdkVersion?: string;
	firstSeen?: string;
	lastSeen?: string;
}

/** A per-service rollup used by agent materialization. */
export interface ServiceRollup {
	serviceName: string;
	environment: string;
	clusterId: string;
	requestCount: number;
	models: string[];
	providers: string[];
}

/**
 * The complete adapter contract. Method groups mirror the product surfaces.
 * Adapters implement every method their `capabilities()` advertises; methods
 * for unsupported capabilities should throw `UnsupportedCapabilityError`.
 */
export interface DataSourceAdapter {
	readonly type: string;
	capabilities(): SourceCapabilities;
	healthCheck(): Promise<HealthCheckResult>;
	validateAISignal(window: QueryTimeRange): Promise<AISignalValidation>;

	// Traces
	listSpans(query: Shield360Query): Promise<DataFrame<NormalizedSpan>>;
	getSpan(spanId: string): Promise<NormalizedSpan | null>;
	getTraceSpans(traceId: string): Promise<NormalizedSpan[]>;
	/**
	 * SHIELD: optional paged read of one trace for the hierarchy view. A
	 * coding-agent session is one trace that can run for days and hold tens
	 * of thousands of spans, more than one `getTraceSpans` read returns.
	 */
	getTraceHierarchyPage?(
		traceId: string,
		opts: TraceHierarchyPageOptions
	): Promise<TraceHierarchyPage>;
	getSpansBySession(
		sessionId: string,
		opts?: SessionSpansOptions
	): Promise<NormalizedSpan[]>;
	aggregateSpans(query: Shield360Query): Promise<DataFrame>;
	/** Optional exact matching-span count for paginated list surfaces. */
	countSpans?(query: Shield360Query): Promise<number | null>;
	/** Optional trace-row count for paginated trace list surfaces. */
	countTraces?(
		query: Shield360Query
	): Promise<{ total: number; truncated: boolean }>;
	/**
	 * Optional trace-level time series built from backend trace summaries.
	 * This avoids treating a bounded full-span sample as the trace volume.
	 */
	traceTimeSeries?(query: Shield360Query): Promise<DataFrame>;
	spanTimeSeries(query: Shield360Query): Promise<DataFrame>;
	distinctValues(key: string, query: Shield360Query): Promise<string[]>;
	attributeKeys(signal: Signal, window: QueryTimeRange): Promise<string[]>;

	// Logs
	listLogs(query: Shield360Query): Promise<DataFrame<NormalizedLog>>;
	getLog(
		logId: string,
		// SHIELD: application logs — the row's service and trace narrow the lookup too.
		opts?: { aroundTimestamp?: string | Date; timeRange?: QueryTimeRange; serviceName?: string; traceId?: string }
	): Promise<NormalizedLog | null>;
	logTimeSeries(query: Shield360Query): Promise<DataFrame>;
	/** SHIELD: traces explorer — facet counts and duration bounds; a source without them is told so. */
	traceFacets?(query: Shield360Query): Promise<import("@/lib/platform/traces/facets").TraceFacets>;
	/** SHIELD: log explorer — facet counts, volume by level and patterns; a source without them is told so. */
	logFacets?(query: Shield360Query): Promise<LogFacets>;
	logLevelSeries?(query: Shield360Query): Promise<DataFrame<LogLevelBucket>>;
	logPatterns?(query: Shield360Query): Promise<DataFrame<LogPattern>>;
	/** SHIELD: log explorer — the lines written just before and after one log. */
	logContext?(anchor: import("@/lib/platform/logs/context").LogContextAnchor): Promise<import("@/lib/platform/logs/context").LogContextLine[]>;

	// Metrics
	listMetricSeries(query: Shield360Query): Promise<DataFrame<NormalizedMetricPoint>>;
	metricTimeSeries(query: Shield360Query): Promise<DataFrame<NormalizedMetricPoint>>;
	metricNames(window: QueryTimeRange): Promise<string[]>;

	// Discovery (agents / clusters)
	discoverServices(window: QueryTimeRange): Promise<DiscoveredService[]>;
	aggregateByService(window: QueryTimeRange): Promise<ServiceRollup[]>;
	sampleTracesForGraph(
		query: Shield360Query,
		maxTraces: number
	): Promise<NormalizedSpan[]>;
}

/** Descriptor of a resolved telemetry source (before adapter binding). */
export interface TelemetrySourceDescriptor {
	/** Source type, e.g. "clickhouse", "datadog", "tempo". */
	type: string;
	/** Stable id: built-in sources use `builtin:<dbConfigId>`. */
	id: string;
	/** Whether this is the implicit built-in ClickHouse source. */
	isBuiltIn: boolean;
	/** Non-secret settings (URLs, site, orgId, etc.). */
	settings: Record<string, unknown>;
	/** Vault secret id holding credentials, if any. */
	secretRef?: string | null;
	/** Backing Shield360 DatabaseConfig for native reads or app-state/vault access. */
	dbConfigId?: string;
	/** Signals this source is configured to serve. */
	signals: Signal[];
	/** Project this source belongs to (null for orphaned/built-in). */
	projectId?: string | null;
	/** Human-readable name. */
	name: string;
	/** Environment partition for this connector instance. */
	environment?: string;
}

/**
 * Factory that binds a resolved descriptor to a concrete adapter instance.
 * CE registers the ClickHouse factory; EE registers vendor factories via the
 * neutral `getExternalDataSourceAdapters()` hook.
 */
export interface DataSourceAdapterFactory {
	type: string;
	create(descriptor: TelemetrySourceDescriptor): DataSourceAdapter;
	/** Static, type-level descriptor used before any instance is bound. */
	describe(): SourceTypeDescriptor;
}

/** Thrown by adapters when a surface requests an unsupported capability. */
/** SHIELD: log explorer — counts per facet value and per log field value. */
export interface LogFacets {
	facets: Record<string, { value: string; count: number }[]>;
	fields: Record<string, { value: string; count: number }[]>;
}
export interface LogLevelBucket {
	label: string;
	level: string;
	count: number;
}
export interface LogPattern {
	pattern: string;
	count: number;
	levels: string[];
	example: string;
	firstSeen: string;
	lastSeen: string;
	services: string[];
}

export class UnsupportedCapabilityError extends Error {
	readonly capability: string;
	readonly sourceType: string;
	constructor(sourceType: string, capability: string, message?: string) {
		super(
			message ||
				`Capability "${capability}" is not supported by data source "${sourceType}".`
		);
		this.name = "UnsupportedCapabilityError";
		this.capability = capability;
		this.sourceType = sourceType;
	}
}
