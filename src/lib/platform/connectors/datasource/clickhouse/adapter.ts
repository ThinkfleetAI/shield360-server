/**
 * ClickHouse reference DataSourceAdapter (CE).
 *
 * This is the default/reference implementation of the pluggable telemetry
 * contract. It reads Shield360's own `otel_traces|logs|metrics` tables via the
 * existing `dataCollector` choke point and the already-tested query builders,
 * normalizing results into the vendor-agnostic contract shapes. External
 * vendor adapters (EE) implement the same contract against their APIs.
 *
 * It advertises the full ClickHouse capability set (trace tree, span events,
 * server-side aggregation, span mutation, distinct values, cross-trace coding
 * sessions, raw queries), so surfaces never degrade on the native path.
 */

import { aggregateFromRollups } from "@/lib/platform/telemetry/trace-rollups/reads";
import { dataCollector } from "@/lib/platform/common";
// SHIELD: log explorer — surrounding lines.
import { readLogContext } from "@/lib/platform/logs/context-read";
import type { LogContextAnchor, LogContextLine } from "@/lib/platform/logs/context";
import {
	queryScopedTracesSql,
	scopedWhere,
	traceReadScope,
} from "@/lib/platform/traces/clickhouse-read";
import {
	getRequests,
	getAttributeKeys,
} from "@/lib/platform/request";
import {
	getLogs,
	getLogByRowId,
	getMetrics,
	getMetricsConfig,
	getMetricDetail,
	getLogsConfig,
	getSignalSummary,
	getLogAttributeKeys,
	getMetricAttributeKeys,
	getLogFacets,
	getLogLevelSeries,
	getLogPatterns,
} from "@/lib/platform/observability";
import { getFilterWhereCondition } from "@/helpers/server/platform";
import {
	aiSelectorToClickHouse,
	AI_SELECTOR_MARKERS,
} from "../ai-selector";
import type {
	AISignalValidation,
	DataFrame,
	DataSourceAdapter,
	DiscoveredService,
	HealthCheckResult,
	LogFacets,
	LogLevelBucket,
	LogPattern,
	NormalizedLog,
	NormalizedMetricPoint,
	NormalizedSpan,
	Shield360Query,
	QueryTimeRange,
	ServiceRollup,
	Signal,
	SourceCapabilities,
	SourceTypeDescriptor,
	TelemetrySourceDescriptor,
	SessionSpansOptions,
	TraceHierarchyPage,
	TraceHierarchyPageOptions,
} from "../types";
import { normalizeLogRow, normalizeSpanRow } from "./normalize";
import { toMetricParams } from "./query-map";
import { getTraceFacets, type TraceFacets } from "@/lib/platform/traces/facets";
import {
	DEFAULT_RAW_RETENTION_MS,
	knownRawRetentionMs,
} from "@/lib/platform/otlp/retention";

function escapeCH(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

const SAFE_CH_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ALLOWED_CH_FIELDS = new Set([
	"SpanId",
	"TraceId",
	"ParentSpanId",
	"SpanName",
	"ServiceName",
	"Duration",
	"Timestamp",
	"StatusCode",
	"StatusMessage",
	"Kind",
	"TraceType",
]);

function safeAlias(value: unknown, fallback: string): string {
	const alias = String(value || fallback);
	if (!SAFE_CH_IDENTIFIER.test(alias)) {
		throw new Error("Invalid dashboard aggregation alias");
	}
	return alias;
}

function assertLegacyReadSucceeded(result: { err?: unknown }): void {
	if (!result.err) return;
	throw result.err instanceof Error ? result.err : new Error(String(result.err));
}

/** Format a Date to a ClickHouse UTC datetime literal. */
function chDateTime(date: Date): string {
	return date.toISOString().replace("T", " ").replace("Z", "").split(".")[0];
}

// SHIELD: a trace-hierarchy page reads at most this many ancestor rounds
// (span -> parent -> grandparent ...) and this many ids per round.
const HIERARCHY_ANCESTOR_ROUNDS = 16;
const HIERARCHY_ANCESTOR_BATCH = 500;
const ZERO_SPAN_IDS = new Set(["", "0".repeat(16), "0".repeat(32)]);
const NANOS = /^\d{1,20}$/;

function nanosToIso(nanos: string): string | undefined {
	if (!NANOS.test(nanos) || nanos === "0") return undefined;
	const ms = Number(BigInt(nanos) / BigInt(1_000_000));
	return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function timeRangeClause(range: QueryTimeRange, column = "Timestamp"): string {
	return `${column} >= '${chDateTime(range.start)}' AND ${column} <= '${chDateTime(
		range.end
	)}'`;
}

/**
 * Map attribute lookups are String-typed; Duration and arithmetic on it are
 * already numeric. `toFloat64OrZero` / `OrNull` only accept String arguments
 * in ClickHouse — wrapping `Duration / 1e9` breaks group-by aggregations.
 */
function coerceNumericExpr(expr: string): string {
	if (
		expr.startsWith("SpanAttributes[") ||
		expr.startsWith("ResourceAttributes[")
	) {
		return `toFloat64OrZero(${expr})`;
	}
	return expr;
}

const AGG_FN_MAP: Record<string, (field: string) => string> = {
	count: () => "count()",
	sum: (f) => `sum(${coerceNumericExpr(f)})`,
	avg: (f) => `avg(${coerceNumericExpr(f)})`,
	min: (f) => `min(${coerceNumericExpr(f)})`,
	max: (f) => `max(${coerceNumericExpr(f)})`,
	p50: (f) => `quantile(0.5)(${coerceNumericExpr(f)})`,
	p90: (f) => `quantile(0.9)(${coerceNumericExpr(f)})`,
	p95: (f) => `quantile(0.95)(${coerceNumericExpr(f)})`,
	p99: (f) => `quantile(0.99)(${coerceNumericExpr(f)})`,
	cardinality: (f) => `uniqExact(${f})`,
};

/** Resolve a group-by / field key to a ClickHouse expression. */
function fieldToExpr(field: string): string {
	const scoped = field.match(/^(span|resource):(.+)$/);
	if (scoped) {
		const [, scope, key] = scoped;
		return `${scope === "resource" ? "ResourceAttributes" : "SpanAttributes"}['${escapeCH(key)}']`;
	}
	if (field === "duration") return "Duration / 1000000000";
	if (field === "service.name") {
		return "ResourceAttributes['service.name']";
	}
	if (field === "deployment.environment") {
		return "ResourceAttributes['deployment.environment']";
	}
	// OTel GenAI renamed gen_ai.system → gen_ai.provider.name (1.30+). Coalesce
	// so group-by / filters work for both legacy and current SDK emits.
	if (field === "gen_ai.provider.name" || field === "gen_ai.system") {
		return `nullIf(coalesce(nullIf(SpanAttributes['gen_ai.provider.name'], ''), nullIf(SpanAttributes['gen_ai.system'], '')), '')`;
	}
	if (field === "SpanName" || field === "ServiceName" || field === "Duration") {
		return field;
	}
	// Treat dotted keys as span attributes by default.
	if (field.includes(".")) {
		return `SpanAttributes['${escapeCH(field)}']`;
	}
	if (!ALLOWED_CH_FIELDS.has(field)) {
		throw new Error(`Unsupported ClickHouse field: ${field}`);
	}
	return field;
}

function rawTracesRetention(dbConfigId?: string): { retentionMs?: number } {
	const known = knownRawRetentionMs("traces", dbConfigId);
	if (known === null) return {};
	return { retentionMs: known ?? DEFAULT_RAW_RETENTION_MS };
}

export class ClickHouseAdapter implements DataSourceAdapter {
	readonly type = "clickhouse";
	readonly sampleCacheKey: string;
	private readonly descriptor: TelemetrySourceDescriptor;

	constructor(descriptor: TelemetrySourceDescriptor) {
		this.descriptor = descriptor;
		this.sampleCacheKey = descriptor.id;
	}

	private get dbConfigId(): string | undefined {
		return this.descriptor.dbConfigId;
	}

	// SHIELD: application logs — the log filter values (services, severities,
	// environments) come from one query; asking for each key at once (the logs
	// config read does) shares the read in flight rather than scanning the
	// logs three times. Nothing is kept once it settles.
	private logsConfigInFlight = new Map<string, ReturnType<typeof getLogsConfig>>();

	private logsConfig(query: Shield360Query) {
		const key = JSON.stringify([query.timeRange, query.filters || []]);
		const pending = this.logsConfigInFlight.get(key);
		if (pending) return pending;
		const result = getLogsConfig(toMetricParams(query, this.dbConfigId));
		this.logsConfigInFlight.set(key, result);
		const forget = () => this.logsConfigInFlight.delete(key);
		result.then(forget, forget);
		return result;
	}

	capabilities(): SourceCapabilities {
		return {
			signals: ["traces", "logs", "metrics"],
			traceTree: true,
			spanEvents: true,
			serverAggregation: true,
			spanMutation: true,
			distinctValues: true,
			crossTraceSession: true,
			rawQuery: true,
			// SHIELD: the traces table's TTL, as last read from the database
			// (otlp/retention.ts), else the collector's configured default.
			...rawTracesRetention(this.dbConfigId),
		};
	}

	async healthCheck(): Promise<HealthCheckResult> {
		const start = Date.now();
		const { err, data } = await dataCollector({}, "ping", this.dbConfigId);
		return {
			ok: !err && !!data,
			message: err ? String(err) : undefined,
			latencyMs: Date.now() - start,
		};
	}

	async validateAISignal(window: QueryTimeRange): Promise<AISignalValidation> {
		const scope = await traceReadScope(this.dbConfigId);
		const query = `SELECT CAST(COUNT(*) AS INTEGER) AS c
			FROM ${scope.table}
			WHERE ${scopedWhere(scope, `${timeRangeClause(window)} AND ${aiSelectorToClickHouse()}`)}`;
		const { data, err } = await queryScopedTracesSql(query, scope, this.dbConfigId);
		const sampleCount = (data as { c?: number }[])?.[0]?.c ?? 0;
		return {
			ok: !err && sampleCount > 0,
			sampleCount,
			missingAttributes: [],
			message: err ? String(err) : undefined,
		};
	}

	// ---- Traces -----------------------------------------------------------

	async listSpans(query: Shield360Query): Promise<DataFrame<NormalizedSpan>> {
		const start = Date.now();
		const result = await getRequests(toMetricParams(query, this.dbConfigId));
		assertLegacyReadSucceeded(result);
		const rows = ((result.records as Record<string, unknown>[]) || []).map(
			normalizeSpanRow
		);
		return {
			fields: spanFields(),
			rows,
			meta: {
				latencyMs: Date.now() - start,
				rowsScanned: Number(result.total) || rows.length,
				nextCursor: (result as { nextCursor?: { ts: string; spanId: string } | null }).nextCursor ?? null,
			},
		};
	}

	async getSpan(spanId: string): Promise<NormalizedSpan | null> {
		const scope = await traceReadScope(this.dbConfigId);
		const query = `SELECT * FROM ${scope.table}
			WHERE ${scopedWhere(scope, `SpanId = '${escapeCH(spanId)}'`)}
			LIMIT 1`;
		const result = await queryScopedTracesSql(query, scope, this.dbConfigId);
		assertLegacyReadSucceeded(result);
		const record = (result.data as unknown[])?.[0];
		return record
			? normalizeSpanRow(record as Record<string, unknown>)
			: null;
	}

	async getTraceSpans(traceId: string): Promise<NormalizedSpan[]> {
		const scope = await traceReadScope(this.dbConfigId);
		const query = `SELECT * FROM ${scope.table}
			WHERE ${scopedWhere(scope, `TraceId = '${escapeCH(traceId)}'`)}
			ORDER BY Timestamp ASC
			LIMIT 5000`;
		const result = await queryScopedTracesSql(query, scope, this.dbConfigId);
		assertLegacyReadSucceeded(result);
		const { data } = result;
		return ((data as Record<string, unknown>[]) || []).map(normalizeSpanRow);
	}

	/**
	 * SHIELD: one page of a trace for the hierarchy view.
	 *
	 * `getTraceSpans` returns the first 5000 spans by time, so a span late in
	 * a long trace (a coding-agent session is one trace for its whole life,
	 * days and tens of thousands of spans) was never among them and the
	 * hierarchy answered "span not found". This reads the trace's size and
	 * time bounds first, bounds the page read to them, starts the page at the
	 * requested span unless an offset is given, and then fetches the
	 * ancestors the page's spans hang from wherever they are in the trace.
	 */
	async getTraceHierarchyPage(
		traceId: string,
		opts: TraceHierarchyPageOptions
	): Promise<TraceHierarchyPage> {
		const scope = await traceReadScope(this.dbConfigId);
		const tid = escapeCH(traceId);
		const sid = escapeCH(opts.spanId || "");
		const limit = Math.max(1, Math.floor(opts.limit));
		const statsSql = `SELECT
				toUInt64(count()) AS total,
				toString(toUnixTimestamp64Nano(min(Timestamp))) AS first_ns,
				toString(toUnixTimestamp64Nano(max(Timestamp))) AS last_ns,
				toString(toUnixTimestamp64Nano(minIf(Timestamp, SpanId = '${sid}'))) AS selected_ns,
				toUInt64(countIf(SpanId = '${sid}')) AS selected_found
			FROM ${scope.table}
			WHERE ${scopedWhere(scope, `TraceId = '${tid}'`)}`;
		const statsResult = await queryScopedTracesSql(statsSql, scope, this.dbConfigId);
		assertLegacyReadSucceeded(statsResult);
		const stats = ((statsResult.data as Record<string, unknown>[]) || [])[0] || {};
		const total = Number(stats.total) || 0;
		const selectedFound = Boolean(sid) && Number(stats.selected_found) > 0;
		const firstNs = String(stats.first_ns ?? "");
		const lastNs = String(stats.last_ns ?? "");
		if (!total || !NANOS.test(firstNs) || !NANOS.test(lastNs)) {
			return { spans: [], total: 0, offset: 0, limit, pageSpans: 0, selectedFound: false };
		}
		// Every later read is bounded to the trace's own time range, so the
		// partitions outside it are never opened.
		const inTrace = `TraceId = '${tid}'
			AND Timestamp >= fromUnixTimestamp64Nano(toInt64(${firstNs}))
			AND Timestamp <= fromUnixTimestamp64Nano(toInt64(${lastNs}))`;

		let offset = 0;
		if (opts.offset !== undefined && Number.isSafeInteger(opts.offset) && opts.offset >= 0) {
			offset = Math.min(opts.offset, Math.max(0, total - 1));
			offset -= offset % limit;
		} else if (selectedFound && total > limit) {
			const selectedNs = String(stats.selected_ns ?? "");
			if (NANOS.test(selectedNs)) {
				const at = `fromUnixTimestamp64Nano(toInt64(${selectedNs}))`;
				const positionSql = `SELECT toUInt64(count()) AS position
					FROM ${scope.table}
					WHERE ${scopedWhere(scope, `${inTrace}
						AND (Timestamp < ${at} OR (Timestamp = ${at} AND SpanId < '${sid}'))`)}`;
				const positionResult = await queryScopedTracesSql(positionSql, scope, this.dbConfigId);
				assertLegacyReadSucceeded(positionResult);
				const position =
					Number(((positionResult.data as Record<string, unknown>[]) || [])[0]?.position) || 0;
				offset = position - (position % limit);
			}
		}

		const pageSql = `SELECT * FROM ${scope.table}
			WHERE ${scopedWhere(scope, inTrace)}
			ORDER BY Timestamp ASC, SpanId ASC
			LIMIT ${limit} OFFSET ${offset}`;
		const pageResult = await queryScopedTracesSql(pageSql, scope, this.dbConfigId);
		assertLegacyReadSucceeded(pageResult);
		const spans = ((pageResult.data as Record<string, unknown>[]) || []).map(normalizeSpanRow);
		const pageSpans = spans.length;

		// Ancestors outside the page: a parent that started before the page,
		// or a session root written only when the session ended.
		const known = new Set(spans.map((span) => span.spanId));
		const searched = new Set<string>();
		for (let round = 0; round < HIERARCHY_ANCESTOR_ROUNDS; round += 1) {
			const wanted = Array.from(
				new Set(
					spans
						.map((span) => span.parentSpanId)
						.filter((id) => !ZERO_SPAN_IDS.has(id || "") && !known.has(id) && !searched.has(id))
				)
			).slice(0, HIERARCHY_ANCESTOR_BATCH);
			if (!wanted.length) break;
			wanted.forEach((id) => searched.add(id));
			const ids = wanted.map((id) => `'${escapeCH(id)}'`).join(", ");
			const ancestorSql = `SELECT * FROM ${scope.table}
				WHERE ${scopedWhere(scope, `${inTrace} AND SpanId IN (${ids})`)}
				ORDER BY Timestamp ASC
				LIMIT ${wanted.length * 2}`;
			const ancestorResult = await queryScopedTracesSql(ancestorSql, scope, this.dbConfigId);
			assertLegacyReadSucceeded(ancestorResult);
			const found = ((ancestorResult.data as Record<string, unknown>[]) || []).map(normalizeSpanRow);
			if (!found.length) break;
			for (const span of found) {
				if (known.has(span.spanId)) continue;
				known.add(span.spanId);
				spans.push(span);
			}
		}

		return {
			spans,
			total,
			offset,
			limit,
			pageSpans,
			selectedFound,
			firstTimestamp: nanosToIso(firstNs),
			lastTimestamp: nanosToIso(lastNs),
		};
	}

	async getSpansBySession(
		sessionId: string,
		opts?: SessionSpansOptions
	): Promise<NormalizedSpan[]> {
		const scope = await traceReadScope(this.dbConfigId);
		const s = escapeCH(sessionId);
		// SHIELD: optional bounds so an expansion does not scan the whole
		// retention window for a session that lasted a day.
		const bounds = [
			opts?.start && Number.isFinite(opts.start.getTime())
				? `Timestamp >= parseDateTime64BestEffort('${opts.start.toISOString()}', 9)`
				: "",
			opts?.end && Number.isFinite(opts.end.getTime())
				? `Timestamp <= parseDateTime64BestEffort('${opts.end.toISOString()}', 9)`
				: "",
			opts?.excludeTraceId ? `TraceId != '${escapeCH(opts.excludeTraceId)}'` : "",
		]
			.filter(Boolean)
			.map((clause) => ` AND ${clause}`)
			.join("");
		const limit =
			opts?.limit && Number.isSafeInteger(opts.limit) && opts.limit > 0
				? Math.min(opts.limit, 5000)
				: 5000;
		const query = `SELECT * FROM ${scope.table}
			WHERE ${scopedWhere(scope, `(SpanAttributes['${AI_SELECTOR_MARKERS.codingSessionId}'] = '${s}'
				OR ResourceAttributes['coding_agent.agent.parent_id'] = '${s}'
				OR SpanAttributes['coding_agent.agent.parent_id'] = '${s}')${bounds}`)}
			ORDER BY Timestamp ASC
			LIMIT ${limit}`;
		const result = await queryScopedTracesSql(query, scope, this.dbConfigId);
		assertLegacyReadSucceeded(result);
		const { data } = result;
		return ((data as Record<string, unknown>[]) || []).map(normalizeSpanRow);
	}

	async aggregateSpans(query: Shield360Query): Promise<DataFrame> {
		const start = Date.now();
		const params = toMetricParams(query, this.dbConfigId);
		const groupExprs = (query.groupBy || []).map(
			(g, i) => `${fieldToExpr(g)} AS g${i}`
		);
		const aggExprs = (query.aggregations || [{ fn: "count" as const }]).map(
			(a, i) => {
				const fn = AGG_FN_MAP[a.fn] || AGG_FN_MAP.count;
				const field = a.field ? fieldToExpr(a.field) : "";
				return `${fn(field)} AS ${safeAlias(a.as, `agg${i}`)}`;
			}
		);
		const selects = [...groupExprs, ...aggExprs].join(", ");
		const groupBy = query.groupBy?.length
			? `GROUP BY ${query.groupBy.map((_, i) => `g${i}`).join(", ")}`
			: "";
		const where = [
			getFilterWhereCondition(params, true),
			query.aiSelector !== false ? aiSelectorToClickHouse() : "",
		]
			.filter(Boolean)
			.join(" AND ");
		const scope = await traceReadScope(this.dbConfigId);
		// SHIELD: a long window reads the span rollups when they hold it and the
		// aggregations and groups are ones they keep (telemetry/trace-rollups).
		const fromRollups = await aggregateFromRollups(params, {
			tracesTable: scope.table,
			run: (q) => queryScopedTracesSql(q, scope, this.dbConfigId),
			aiSelector: query.aiSelector !== false,
			groups: (query.groupBy || []).map((field) => ({ field, raw: fieldToExpr(field) })),
			aggregations: (query.aggregations || [{ fn: "count" as const }]).map((a, i) => ({
				fn: AGG_FN_MAP[a.fn] ? a.fn : "count",
				field: a.field,
				alias: safeAlias(a.as, `agg${i}`),
			})),
			limit: query.limit,
		});
		if (fromRollups) {
			return { fields: [], rows: fromRollups, meta: { latencyMs: Date.now() - start } };
		}
		const sql = `SELECT ${selects} FROM ${scope.table}
			WHERE ${scopedWhere(scope, where)} ${groupBy}
			${query.limit ? `LIMIT ${Number(query.limit)}` : ""}`;
		const result = await queryScopedTracesSql(sql, scope, this.dbConfigId);
		assertLegacyReadSucceeded(result);
		const { data } = result;
		return {
			fields: [],
			rows: (data as Record<string, unknown>[]) || [],
			meta: { latencyMs: Date.now() - start },
		};
	}

	async spanTimeSeries(query: Shield360Query): Promise<DataFrame> {
		const start = Date.now();
		const summary = await getSignalSummary(
			toMetricParams(query, this.dbConfigId),
			"traces"
		);
		assertLegacyReadSucceeded(summary);
		return {
			fields: [],
			rows: (summary.buckets as Record<string, unknown>[]) || [],
			meta: { latencyMs: Date.now() - start },
		};
	}

	async distinctValues(key: string, query: Shield360Query): Promise<string[]> {
		if (query.signal === "logs") {
			const result = await this.logsConfig(query);
			assertLegacyReadSucceeded(result);
			const { data } = result;
			const row = (data as Record<string, unknown>[] | undefined)?.[0] || {};
			if (key === "service.name") return (row.services as string[]) || [];
			if (key === "severity") return (row.severities as string[]) || [];
			// SHIELD: application logs — the explorer's environment filter.
			if (key === "deployment.environment") return (row.environments as string[]) || [];
			return [];
		}
		if (query.signal === "metrics") {
			const result = await getMetricsConfig(toMetricParams(query, this.dbConfigId));
			assertLegacyReadSucceeded(result);
			const { data } = result;
			const row = (data as Record<string, unknown>[] | undefined)?.[0] || {};
			if (key === "service.name") return (row.services as string[]) || [];
			if (key === "metric.name" || key === "MetricName") {
				return (row.metricNames as string[]) || [];
			}
			return [];
		}
		const expr = fieldToExpr(key);
		const where = [
			timeRangeClause(query.timeRange),
			query.aiSelector !== false ? aiSelectorToClickHouse() : "",
		]
			.filter(Boolean)
			.join(" AND ");
		const scope = await traceReadScope(this.dbConfigId);
		const sql = `SELECT DISTINCT ${expr} AS v FROM ${scope.table}
			WHERE ${scopedWhere(scope, where)} AND notEmpty(toString(${expr}))
			ORDER BY v
			LIMIT 1000`;
		const result = await queryScopedTracesSql(sql, scope, this.dbConfigId);
		assertLegacyReadSucceeded(result);
		const { data } = result;
		return ((data as { v?: unknown }[]) || [])
			.map((r) => String(r.v ?? ""))
			.filter(Boolean);
	}

	async attributeKeys(signal: Signal, _window: QueryTimeRange): Promise<string[]> {
		if (signal === "logs") {
			const r = await getLogAttributeKeys(
				paramsForWindow(_window, this.dbConfigId)
			);
			return dedupeKeys(r);
		}
		if (signal === "metrics") {
			const r = await getMetricAttributeKeys(
				paramsForWindow(_window, this.dbConfigId)
			);
			return dedupeKeys(r);
		}
		const r = await getAttributeKeys(paramsForWindow(_window, this.dbConfigId));
		return [
			...(r.spanAttributeKeys || []),
			...(r.resourceAttributeKeys || []),
		];
	}

	// ---- Logs -------------------------------------------------------------

	async listLogs(query: Shield360Query): Promise<DataFrame<NormalizedLog>> {
		const start = Date.now();
		const result = await getLogs(toMetricParams(query, this.dbConfigId));
		assertLegacyReadSucceeded(result);
		const rows = ((result.records as Record<string, unknown>[]) || []).map(
			normalizeLogRow
		);
		return {
			fields: [],
			rows,
			meta: { latencyMs: Date.now() - start, rowsScanned: Number(result.total) || rows.length },
		};
	}

	async getLog(
		logId: string,
		opts?: { aroundTimestamp?: string | Date; serviceName?: string; traceId?: string }
	): Promise<NormalizedLog | null> {
		// SHIELD: application logs — the list's timestamp, service and trace bound the lookup.
		const result = await getLogByRowId(logId, this.dbConfigId, {
			aroundTimestamp: opts?.aroundTimestamp,
			serviceName: opts?.serviceName,
			traceId: opts?.traceId,
		});
		assertLegacyReadSucceeded(result);
		const { record } = result;
		return record ? normalizeLogRow(record as Record<string, unknown>) : null;
	}

	async logTimeSeries(query: Shield360Query): Promise<DataFrame> {
		const start = Date.now();
		const summary = await getSignalSummary(
			toMetricParams(query, this.dbConfigId),
			"logs"
		);
		assertLegacyReadSucceeded(summary);
		return {
			fields: [],
			rows: (summary.buckets as Record<string, unknown>[]) || [],
			meta: { latencyMs: Date.now() - start },
		};
	}

	// SHIELD: traces explorer — facets and duration bounds over the traces list's filters.
	async traceFacets(query: Shield360Query): Promise<TraceFacets> {
		return getTraceFacets(toMetricParams(query, this.dbConfigId));
	}

	// SHIELD: log explorer — facets, volume by level and patterns over the list's filters.
	async logFacets(query: Shield360Query): Promise<LogFacets> {
		const result = await getLogFacets(toMetricParams(query, this.dbConfigId));
		assertLegacyReadSucceeded(result);
		return { facets: result.facets, fields: result.fields };
	}

	async logLevelSeries(query: Shield360Query): Promise<DataFrame<LogLevelBucket>> {
		const start = Date.now();
		const result = await getLogLevelSeries(toMetricParams(query, this.dbConfigId));
		assertLegacyReadSucceeded(result);
		return { fields: [], rows: result.rows, meta: { latencyMs: Date.now() - start } };
	}

	async logPatterns(query: Shield360Query): Promise<DataFrame<LogPattern>> {
		const start = Date.now();
		const result = await getLogPatterns(toMetricParams(query, this.dbConfigId));
		assertLegacyReadSucceeded(result);
		return { fields: [], rows: result.patterns, meta: { latencyMs: Date.now() - start } };
	}

	// SHIELD: log explorer — surrounding lines.
	async logContext(anchor: LogContextAnchor): Promise<LogContextLine[]> {
		return readLogContext(this.dbConfigId, anchor);
	}

	// ---- Metrics ----------------------------------------------------------

	async listMetricSeries(
		query: Shield360Query
	): Promise<DataFrame<NormalizedMetricPoint>> {
		const start = Date.now();
		const result = await getMetrics(toMetricParams(query, this.dbConfigId));
		assertLegacyReadSucceeded(result);
		const records =
			(result as { records?: Record<string, unknown>[] }).records ||
			((result as { data?: Record<string, unknown>[] }).data as
				| Record<string, unknown>[]
				| undefined) ||
			[];
		const rows = records.map((row) => ({
			metricName: String(row.metricName || ""),
			description: row.metricDescription ? String(row.metricDescription) : undefined,
			unit: row.metricUnit ? String(row.metricUnit) : undefined,
			serviceName: row.serviceName ? String(row.serviceName) : undefined,
			timestamp: String(row.lastSeen || ""),
			value: Number(row.latestValue || 0),
			attributes: {},
			resourceAttributes: {},
		}));
		return {
			fields: [],
			rows,
			meta: {
				latencyMs: Date.now() - start,
				rowsScanned: Number((result as { total?: unknown }).total) || rows.length,
			},
		};
	}

	async metricTimeSeries(
		query: Shield360Query
	): Promise<DataFrame<NormalizedMetricPoint>> {
		const metricFilter = (query.filters || []).find(
			(filter) => filter.target === "spanName"
		);
		const metricName = Array.isArray(metricFilter?.value)
			? metricFilter?.value[0]
			: metricFilter?.value;
		if (metricName) {
			const serviceFilter = (query.filters || []).find(
				(filter) => filter.target === "attribute" && filter.key === "service.name"
			);
			const serviceName = Array.isArray(serviceFilter?.value)
				? serviceFilter?.value[0]
				: serviceFilter?.value;
			const detail = await getMetricDetail(
				String(metricName),
				undefined,
				serviceName ? String(serviceName) : undefined,
				toMetricParams(query, this.dbConfigId)
			);
			assertLegacyReadSucceeded(detail);
			const rows = ((detail.series || []) as Array<Record<string, unknown>>).map(
				(row) => ({
					metricName: String(metricName),
					serviceName: serviceName ? String(serviceName) : undefined,
					timestamp: String(row.request_time || ""),
					value: Number(row.value || 0),
					attributes: {},
					resourceAttributes: {},
				})
			);
			return { fields: [], rows };
		}
		const summary = await getSignalSummary(
			toMetricParams(query, this.dbConfigId),
			"metrics"
		);
		assertLegacyReadSucceeded(summary);
		return {
			fields: [],
			rows: summary.buckets as unknown as NormalizedMetricPoint[],
		};
	}

	async metricNames(window: QueryTimeRange): Promise<string[]> {
		const result = await getMetricsConfig(
			paramsForWindow(window, this.dbConfigId)
		);
		assertLegacyReadSucceeded(result);
		const { data } = result;
		const cfg = (data as { metricNames?: string[] }[])?.[0];
		return cfg?.metricNames || [];
	}

	// ---- Discovery --------------------------------------------------------

	async discoverServices(window: QueryTimeRange): Promise<DiscoveredService[]> {
		const scope = await traceReadScope(this.dbConfigId);
		const sql = `SELECT
				ServiceName AS serviceName,
				any(ResourceAttributes['deployment.environment']) AS environment,
				any(ResourceAttributes['k8s.cluster.name']) AS clusterId,
				any(ResourceAttributes['telemetry.sdk.name']) AS sdkName,
				any(ResourceAttributes['telemetry.sdk.language']) AS sdkLanguage,
				any(ResourceAttributes['telemetry.sdk.version']) AS sdkVersion,
				min(Timestamp) AS firstSeen,
				max(Timestamp) AS lastSeen
			FROM ${scope.table}
			WHERE ${scopedWhere(scope, `${timeRangeClause(window)} AND ${aiSelectorToClickHouse()}`)}
			GROUP BY ServiceName`;
		const result = await queryScopedTracesSql(sql, scope, this.dbConfigId);
		assertLegacyReadSucceeded(result);
		const { data } = result;
		return ((data as Record<string, unknown>[]) || []).map((r) => ({
			serviceName: String(r.serviceName ?? ""),
			environment: String(r.environment ?? ""),
			clusterId: String(r.clusterId ?? ""),
			sdkName: r.sdkName ? String(r.sdkName) : undefined,
			sdkLanguage: r.sdkLanguage ? String(r.sdkLanguage) : undefined,
			sdkVersion: r.sdkVersion ? String(r.sdkVersion) : undefined,
			firstSeen: r.firstSeen ? String(r.firstSeen) : undefined,
			lastSeen: r.lastSeen ? String(r.lastSeen) : undefined,
		}));
	}

	async aggregateByService(window: QueryTimeRange): Promise<ServiceRollup[]> {
		const scope = await traceReadScope(this.dbConfigId);
		const sql = `SELECT
				ServiceName AS serviceName,
				any(ResourceAttributes['deployment.environment']) AS environment,
				any(ResourceAttributes['k8s.cluster.name']) AS clusterId,
				CAST(COUNT(*) AS INTEGER) AS requestCount,
				groupUniqArray(SpanAttributes['gen_ai.request.model']) AS models,
				groupUniqArray(SpanAttributes['gen_ai.system']) AS providers
			FROM ${scope.table}
			WHERE ${scopedWhere(scope, `${timeRangeClause(window)} AND ${aiSelectorToClickHouse()}`)}
			GROUP BY ServiceName`;
		const result = await queryScopedTracesSql(sql, scope, this.dbConfigId);
		assertLegacyReadSucceeded(result);
		const { data } = result;
		return ((data as Record<string, unknown>[]) || []).map((r) => ({
			serviceName: String(r.serviceName ?? ""),
			environment: String(r.environment ?? ""),
			clusterId: String(r.clusterId ?? ""),
			requestCount: Number(r.requestCount) || 0,
			models: ((r.models as string[]) || []).filter(Boolean),
			providers: ((r.providers as string[]) || []).filter(Boolean),
		}));
	}

	async sampleTracesForGraph(
		query: Shield360Query,
		maxTraces: number
	): Promise<NormalizedSpan[]> {
		const scope = await traceReadScope(this.dbConfigId);
		const params = toMetricParams(query, this.dbConfigId);
		const where = [
			getFilterWhereCondition(params, true),
			query.aiSelector !== false ? aiSelectorToClickHouse() : "",
		]
			.filter(Boolean)
			.join(" AND ");
		const traceIdSql = `SELECT DISTINCT TraceId FROM ${scope.table}
			WHERE ${scopedWhere(scope, where)}
			ORDER BY TraceId
			LIMIT ${Number(maxTraces) || 100}`;
		const idResult = await queryScopedTracesSql(
			traceIdSql,
			scope,
			this.dbConfigId
		);
		assertLegacyReadSucceeded(idResult);
		const idRows = idResult.data;
		const traceIds = ((idRows as { TraceId?: string }[]) || [])
			.map((r) => r.TraceId)
			.filter((id): id is string => !!id)
			.map((id) => `'${escapeCH(id)}'`);
		if (traceIds.length === 0) return [];
		const spanSql = `SELECT * FROM ${scope.table}
			WHERE ${scopedWhere(scope, `TraceId IN (${traceIds.join(", ")})`)}
			ORDER BY Timestamp ASC
			LIMIT 50000`;
		const result = await queryScopedTracesSql(spanSql, scope, this.dbConfigId);
		assertLegacyReadSucceeded(result);
		const { data } = result;
		return ((data as Record<string, unknown>[]) || []).map(normalizeSpanRow);
	}
}

function spanFields() {
	return [
		{ name: "traceId", type: "string" as const },
		{ name: "spanId", type: "string" as const },
		{ name: "name", type: "string" as const },
		{ name: "timestamp", type: "time" as const },
		{ name: "durationNs", type: "number" as const },
	];
}

function paramsForWindow(window: QueryTimeRange, databaseConfigId?: string) {
	return {
		timeLimit: {
			start: window.start.toISOString(),
			end: window.end.toISOString(),
			type: "CUSTOM",
		},
		databaseConfigId,
	} as unknown as Parameters<typeof getAttributeKeys>[0];
}

function dedupeKeys(result: unknown): string[] {
	const r = result as Record<string, unknown>;
	const out = new Set<string>();
	for (const value of Object.values(r)) {
		if (Array.isArray(value)) {
			for (const v of value) if (typeof v === "string") out.add(v);
		}
	}
	return Array.from(out);
}

/** Factory used by the registry. */
export const clickHouseAdapterFactory = {
	type: "clickhouse",
	create: (descriptor: TelemetrySourceDescriptor): DataSourceAdapter =>
		new ClickHouseAdapter(descriptor),
	describe: (): SourceTypeDescriptor => ({
		type: "clickhouse",
		displayName: "ClickHouse",
		declaredSignals: ["traces", "logs", "metrics"],
		capabilities: {
			traceTree: true,
			spanEvents: true,
			serverAggregation: true,
			spanMutation: true,
			distinctValues: true,
			crossTraceSession: true,
			rawQuery: true,
		},
		correlation: {
			crossSignal: true,
			keys: ["traceId", "spanId", "service", "session"],
		},
		// Built-in source: connection comes from the project's DB config, so the
		// external add/edit form needs no config fields.
		configFields: [],
		authStyle: "none",
	}),
};
