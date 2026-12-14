import { sqlInt } from "@/lib/clickhouse-escape";
import { MetricParams } from "../common";
import type { TraceReadOptions } from "@/lib/platform/connectors/datasource/clickhouse/direct-read";
import { bucketLabelFormat, getSummaryBucket } from "../observability";
import { metricZone } from "@/lib/timezone";
import {
	queryScopedTracesSql,
	scopedWhere,
	traceReadScope,
	type TraceReadScope,
} from "../traces/clickhouse-read";
import {
	getTraceMappingKeyFullPath,
	getTraceMappingKeyFullPaths,
	buildHierarchy,
} from "@/helpers/server/trace";
import { SYNTHETIC_SPAN_ID_PREFIX } from "@/helpers/client/trace";
import { CODING_AGENT_ATTR } from "@/lib/platform/coding-agents/table-details";
import {
	dateTruncGroupingLogic,
	getFilterPreviousParams,
	getFilterWhereCondition,
	getTimeRangeWhereCondition,
} from "@/helpers/server/platform";
import { hasGenerationHealthFilter } from "@/lib/platform/generation-health/classify";
import { hasAgentLoopFilter } from "@/lib/platform/agent-loop/classify";
import {
	escapeClickHouseString,
	buildRequestsOrderByClause,
} from "@/lib/clickhouse-escape";
import {
	isNewestFirst,
	listKeysSql,
	listOrderBy,
	listRowsSql,
	listSliceStarts,
	nextListCursor,
	orderRowsByKeys,
	parseListCursor,
	type ListKey,
} from "./list-page";
import {
	attributeKeysQuery,
	attributeKeysTableFor,
} from "@/lib/platform/telemetry/attribute-keys";
import { countFromRollups } from "@/lib/platform/telemetry/trace-rollups/reads";
import { indexKeyPlan } from "@/lib/platform/telemetry/trace-rollups/index-keys";
import {
	groupedRequestsFromMetrics,
	requestsPerTimeFromMetrics,
} from "@/lib/platform/telemetry/ingest-metrics";

const PREDEFINED_GROUP_BY: Record<string, string> = {
	model: `SpanAttributes['gen_ai.request.model']`,
	// OTel GenAI renamed gen_ai.system -> gen_ai.provider.name (1.30+). The
	// current SDK emits provider.name. This must stay a single-attribute
	// expression so the drill-down customFilter in grouped-table.tsx
	// (SpanAttributes['gen_ai.provider.name'] = <value>) matches the exact
	// same rows this GROUP BY produces.
	provider: `SpanAttributes['gen_ai.provider.name']`,
	spanName: `SpanName`,
	applicationName: `ResourceAttributes['service.name']`,
};

const ALLOWED_FIELD_GROUP_BY = new Set([
	"TraceId",
	"ParentSpanId",
	"TraceState",
	"SpanId",
	"SpanName",
	"SpanKind",
	"ServiceName",
	"ScopeName",
	"ScopeVersion",
	"Timestamp",
	"Duration",
	"StatusCode",
	"StatusMessage",
]);

export function getGroupByExpression(groupBy: string): string | null {
	if (groupBy in PREDEFINED_GROUP_BY) return PREDEFINED_GROUP_BY[groupBy];
	const sep = groupBy.indexOf(":");
	if (sep === -1) {
		const sanitized = escapeClickHouseString(groupBy).trim();
		if (!sanitized) return null;
		return `SpanAttributes['${sanitized}']`;
	}
	const attrType = groupBy.slice(0, sep);
	const key = escapeClickHouseString(groupBy.slice(sep + 1)).trim();
	if (!key) return null;
	if (attrType === "ResourceAttributes") return `ResourceAttributes['${key}']`;
	if (attrType === "Field") {
		const field = key.replace(/[^A-Za-z0-9_.]/g, "");
		if (!field || !ALLOWED_FIELD_GROUP_BY.has(field)) return null;
		return field;
	}
	if (attrType === "SpanAttributes") return `SpanAttributes['${key}']`;
	return `SpanAttributes['${key}']`;
}

export async function getRequestPerTime(params: MetricParams) {
	const { start, end } = params.timeLimit;
	const dateTrunc = dateTruncGroupingLogic(end as Date, start as Date);
	const scope = await traceReadScope(params.databaseConfigId);

	// SHIELD: the series the collector derives at ingest answer this in rows
	// per bucket; the scan below is for windows they do not cover.
	const fromMetrics = await requestsPerTimeFromMetrics(params, scope.table, dateTrunc, (q) =>
		queryScopedTracesSql(q, scope, params.databaseConfigId)
	);
	if (fromMetrics) return fromMetrics;

	const query = `
		SELECT
			CAST(COUNT(*) AS INTEGER) AS total,
			formatDateTime(DATE_TRUNC('${dateTrunc}', Timestamp), '%Y/%m/%d %R') AS request_time
		FROM
			${scope.table}
		WHERE ${scopedWhere(scope, getFilterWhereCondition({ ...params, operationType: "llm" }, true))}
		GROUP BY
			request_time
		ORDER BY
			request_time;
		`;

	return queryScopedTracesSql(query, scope, params.databaseConfigId);
}

export async function getTotalRequests(params: MetricParams) {
	const scope = await traceReadScope(params.databaseConfigId);
	const commonQuery = (parameters: MetricParams) => `
		SELECT
			COUNT(*) AS total_requests,
			'${escapeClickHouseString(String(params.timeLimit.start))}' as start_date
		FROM ${scope.table} 
		WHERE ${scopedWhere(scope, getFilterWhereCondition(parameters, true))}	
	`;

	const previousWhereParams = getFilterPreviousParams(params);
	const query = `
		SELECT
			CAST(current_data.total_requests AS INTEGER) AS total_requests,
			CAST(previous_day.total_requests AS INTEGER) AS previous_total_requests
		FROM
			(
				${commonQuery(params)}
			) as current_data
			JOIN
			(
				${commonQuery(previousWhereParams)}
			) as previous_day
		ON
			current_data.start_date = previous_day.start_date;
	`;

	return queryScopedTracesSql(query, scope, params.databaseConfigId);
}

export async function getAverageRequestDuration(params: MetricParams) {
	const scope = await traceReadScope(params.databaseConfigId);
	const keyPath = `${getTraceMappingKeyFullPath("requestDuration")}`;

	const commonQuery = (parameters: MetricParams) => `
		SELECT
			AVG(${keyPath}) AS average_duration,
			'${escapeClickHouseString(String(params.timeLimit.start))}' as start_date
		FROM ${scope.table}
		WHERE ${scopedWhere(scope, getFilterWhereCondition(parameters, true))} AND isFinite(${keyPath})
	`;

	const currentWhereParams = params;
	const previousWhereParams = getFilterPreviousParams(currentWhereParams);

	const query = `
		SELECT
			CAST(current_data.average_duration AS FLOAT) AS average_duration,
			CAST(previous_day.average_duration AS FLOAT) AS previous_average_duration
		FROM
			(
				${commonQuery(currentWhereParams)}
			) as current_data
			JOIN
			(
				${commonQuery(previousWhereParams)}
			) as previous_day
		ON
			current_data.start_date = previous_day.start_date;
	`;

	return queryScopedTracesSql(query, scope, params.databaseConfigId);
}

export async function getRequestsConfig(params: MetricParams) {
	const scope = await traceReadScope(params.databaseConfigId);
	const select: string[] = [];

	// Provider filter source list. Folds three attribute namespaces
	// into one flat set so the "Provider" dropdown in the filter bar
	// can act as a universal traffic-shaper:
	//   • gen_ai.system   — LLM provider on regular GenAI spans
	//   • db.system       — vector-DB provider on retrieval spans
	//   • coding_agent.client — coding-agent vendor (cursor / codex /
	//     claude_code) on every span we emit from the CLI hook. We
	//     surface it here (rather than building a separate "Vendor"
	//     filter) so operators can untick e.g. "cursor" to hide all
	//     of that vendor's telemetry from any view — the user asked
	//     for vendor visibility without a new control. The WHERE
	//     side of this fold lives in helpers/server/platform.ts.
	// LLM provider lives on gen_ai.provider.name (OTel 1.30+) with a
	// gen_ai.system fallback for legacy spans; fold both plus the
	// vector-DB (db.system) and coding-agent (coding_agent.client)
	// namespaces so the "Provider" dropdown is a universal traffic-shaper.
	const llmProviderArrays = (getTraceMappingKeyFullPaths("provider") as string[])
		.map(
			(path) =>
				`arrayFilter(x -> x != '', groupArray(DISTINCT SpanAttributes['${path}']))`
		)
		.join(",\n\t\t\t");
	select.push(
		`arrayConcat(
			${llmProviderArrays},
			arrayFilter(x -> x != '', groupArray(DISTINCT SpanAttributes['${getTraceMappingKeyFullPath(
			"system"
		)}'])),
			arrayFilter(x -> x != '', groupArray(DISTINCT SpanAttributes['coding_agent.client']))
		) AS providers`
	);

	select.push(
		`CAST(MAX(toFloat64OrZero(SpanAttributes['${getTraceMappingKeyFullPath(
			"cost"
		)}'])) AS FLOAT) AS maxCost`
	);

	select.push(
		`arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT SpanAttributes['${getTraceMappingKeyFullPath(
			"model"
		)}'])) AS models`
	);

	select.push(
		`arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT SpanAttributes['${getTraceMappingKeyFullPath(
			"type"
		)}'])) AS traceTypes`
	);

	select.push(`CAST(COUNT(*) AS INTEGER) AS totalRows`);

	// SHIELD: the application list is the services seen, matching the filter
	// (helpers/server/platform.ts), which reads ServiceName.
	select.push(`arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT ServiceName)) AS applicationNames`);

	select.push(
		`arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT SpanName)) AS spanNames`
	);

	select.push(
		`arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT ServiceName)) AS services`
	);

	select.push(
		// OTel-standard environment is `ResourceAttributes['deployment.environment']`.
		// The legacy `getTraceMappingKeyFullPath("environment")` returns a
		// dotted SpanAttributes path that, wrapped in `ResourceAttributes[...]`,
		// resolves to a non-existent key and silently yields no values.
		`arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT ResourceAttributes['deployment.environment'])) AS environments`
	);

	const query = `SELECT ${select.join(", ")} FROM ${scope.table} 
			WHERE ${scopedWhere(scope, getFilterWhereCondition(params, true))}`;

	return queryScopedTracesSql(query, scope, params.databaseConfigId, readOptions(params));
}

/**
 * SHIELD: the read options a request's params carry: for now the request
 * signal, so a read the browser has abandoned is cancelled on ClickHouse too.
 */
// SHIELD: shared filter bar — `bound` carries its clauses' values (getFilterWhereCondition).
function readOptions(params: MetricParams, bound?: Record<string, unknown>): TraceReadOptions | undefined {
	const query_params = bound && Object.keys(bound).length ? bound : undefined;
	if (!params.signal && !query_params) return undefined;
	return { ...(params.signal ? { abort_signal: params.signal } : {}), ...(query_params ? { query_params } : {}) };
}

export async function getRequests(params: MetricParams) {
	const scope = await traceReadScope(params.databaseConfigId);
	const { limit = 10, offset = 0 } = params;
	const oneRowPerTrace =
		hasGenerationHealthFilter(params.selectedConfig?.generationHealth) ||
		hasAgentLoopFilter(params.selectedConfig?.agentLoop);
	const totalExpr = oneRowPerTrace
		? "CAST(uniqExact(TraceId) AS INTEGER)"
		: "CAST(COUNT(*) AS INTEGER)";
	const bound: Record<string, unknown> = {};
	const where = scopedWhere(scope, getFilterWhereCondition(params, true, bound));

	const countQuery = `SELECT ${totalExpr} AS total	FROM ${scope.table} 
		WHERE ${where}`;

	// SHIELD: the count and the page are independent reads; run them together.
	// A long window counts from the span rollups when they hold it
	// (telemetry/trace-rollups); one row per trace is not something they keep.
	// It is a few rows of a small table, so it is settled before the page starts.
	const run = (q: string) => queryScopedTracesSql(q, scope, params.databaseConfigId, readOptions(params, bound));
	const rollupTotal = oneRowPerTrace ? null : await countFromRollups(params, { tracesTable: scope.table, run });
	const countPromise: Promise<{ err?: unknown; data?: unknown }> =
		rollupTotal !== null ? Promise.resolve({ err: null, data: [{ total: rollupTotal }] }) : run(countQuery);

	// SHIELD: two-phase page read (request/list-page.ts).
	const requestedOrder =
		params.sorting && params.sorting.type && params.sorting.direction
			? buildRequestsOrderByClause(params.sorting.type, params.sorting.direction)
			: "ORDER BY Timestamp DESC";
	const newestFirst = isNewestFirst(requestedOrder);
	const orderBy = listOrderBy(requestedOrder);
	// A cursor names a point in the newest-first order; one row per trace can
	// put a trace on two pages that way, so those lists keep OFFSET.
	const parsedCursor = parseListCursor(params.cursor);
	const cursor =
		newestFirst && !oneRowPerTrace && parsedCursor && parsedCursor !== "invalid"
			? parsedCursor
			: null;
	const pageSize = sqlInt(limit, 10, 10_000);
	const slices = newestFirst ? listSliceStarts(params.timeLimit, cursor) : [null];

	// SHIELD: the newest-first key phase reads the slim trace index when it
	// holds the window (telemetry/trace-rollups/index-keys.ts).
	let keyPlan =
		newestFirst && !oneRowPerTrace ? await indexKeyPlan(params, { tracesTable: scope.table, run }) : null;

	let keys: ListKey[] = [];
	for (let i = 0; i < slices.length; i += 1) {
		const sliceStart = slices[i];
		const { data, err } = await queryScopedTracesSql(
			listKeysSql({
				table: keyPlan?.table ?? scope.table,
				where: keyPlan?.where ?? where,
				orderBy,
				oneRowPerTrace,
				limit,
				offset,
				sliceStart,
				cursor,
			}),
			scope,
			params.databaseConfigId,
			readOptions(params, bound)
		);
		if (err && keyPlan) {
			// The index could not answer: pick the keys from otel_traces instead.
			keyPlan = null;
			i = -1;
			continue;
		}
		if (err) {
			const counted = await countPromise;
			return { err: counted.err || err };
		}
		keys = (data as ListKey[]) || [];
		if (keys.length >= pageSize) break;
	}

	const { data: dataTotal, err: errTotal } = await countPromise;
	if (errTotal) {
		return {
			err: errTotal,
		};
	}

	let records: Record<string, unknown>[] = [];
	if (keys.length) {
		// The agent-loop filter is a subquery over the whole window; the keys
		// already carry it, so it is not run a second time.
		const rowsQuery = listRowsSql({
			table: scope.table,
			where: hasAgentLoopFilter(params.selectedConfig?.agentLoop) ? undefined : where,
			keys,
		});
		const { data, err } = await queryScopedTracesSql(
			rowsQuery,
			scope,
			params.databaseConfigId,
			readOptions(params, bound)
		);
		if (err) return { err };
		records = orderRowsByKeys(keys, (data as Record<string, unknown>[]) || []);
	}

	return {
		err: null,
		records,
		total: (dataTotal as any[])?.[0]?.total || 0,
		nextCursor: newestFirst && !oneRowPerTrace ? nextListCursor(keys, pageSize) : null,
	};
}

const TRACE_ERROR_STATUS = "('STATUS_CODE_ERROR', 'Error', 'ERROR')";

/**
 * Span statuses the trace view reads. The span list's default filter keeps
 * only OK and unset spans (failures belong to the Exceptions tab), but a
 * trace is listed whatever its spans' status: otherwise a trace whose every
 * span failed — a single LLM call refused with a 401 — vanished from the
 * Traces tab and its count, while a partly failed one was listed as an error.
 */
const TRACE_VIEW_STATUS_CODES = [
	"STATUS_CODE_OK",
	"STATUS_CODE_UNSET",
	"Ok",
	"Unset",
	"STATUS_CODE_ERROR",
	"Error",
	"ERROR",
];

function traceViewWhere(scope: TraceReadScope, params: MetricParams, bound?: Record<string, unknown>) {
	return scopedWhere(
		scope,
		getFilterWhereCondition(
			{ ...params, statusCode: params.statusCode ?? TRACE_VIEW_STATUS_CODES },
			true,
			bound
		)
	);
}

function traceSummaryDirection(sorting?: { type?: string; direction?: string }): "ASC" | "DESC" {
	if (sorting?.type === "Timestamp" && sorting.direction === "asc") return "ASC";
	return "DESC";
}

/**
 * Return one representative row for each trace.
 *
 * Page the trace ids that match the active filter first, then aggregate only
 * that page inside the same time window. The root is an empty or all-zero
 * parent, with SpanId as the tie-break. Events and Links are omitted: the
 * table stores them as flattened arrays (`Events.Timestamp`, …), and the
 * detail route loads the chosen span on open.
 *
 * SHIELD: reads go through the project's trace read scope like `getRequests`;
 * limit and offset are clamped with `sqlInt`, the time bounds quoted by
 * `getTimeRangeWhereCondition`, and the sort direction is a fixed keyword.
 */
export async function getTraceSummaries(params: MetricParams) {
	const scope = await traceReadScope(params.databaseConfigId);
	const limit = Math.max(1, sqlInt(params.limit, 10, 500));
	const offset = sqlInt(params.offset, 0, 1_000_000);
	const direction = traceSummaryDirection(params.sorting);
	const bound: Record<string, unknown> = {};
	const where = traceViewWhere(scope, params, bound);
	const timeWhere = scopedWhere(scope, getTimeRangeWhereCondition(params, "t.Timestamp"));
	// Same root rule as pickRootSpan: empty parent, or the 16-zero placeholder.
	const rootRank =
		"if(empty(t.ParentSpanId) OR t.ParentSpanId = '0000000000000000', 0, 1)";
	const rootOrder = `tuple(${rootRank}, t.Timestamp, t.SpanId)`;

	const countQuery = `SELECT CAST(uniqExact(TraceId) AS INTEGER) AS total
		FROM ${scope.table}
		WHERE ${where}`;

	const { data: dataTotal, err: errTotal } = await queryScopedTracesSql(
		countQuery,
		scope,
		params.databaseConfigId,
		readOptions(params, bound)
	);
	if (errTotal) return { err: errTotal };

	const query = `WITH page AS (
		SELECT
			TraceId,
			min(Timestamp) AS TraceStart
		FROM ${scope.table}
		WHERE ${where}
		GROUP BY TraceId
		ORDER BY TraceStart ${direction}
		LIMIT ${limit}
		OFFSET ${offset}
	)
	SELECT
		t.TraceId AS TraceId,
		argMin(t.SpanId, ${rootOrder}) AS SpanId,
		argMin(t.ParentSpanId, ${rootOrder}) AS ParentSpanId,
		argMin(t.TraceState, ${rootOrder}) AS TraceState,
		argMin(t.SpanName, ${rootOrder}) AS SpanName,
		argMin(t.SpanKind, ${rootOrder}) AS SpanKind,
		argMin(t.ServiceName, ${rootOrder}) AS ServiceName,
		argMin(t.ResourceAttributes, ${rootOrder}) AS ResourceAttributes,
		argMin(t.ScopeName, ${rootOrder}) AS ScopeName,
		argMin(t.ScopeVersion, ${rootOrder}) AS ScopeVersion,
		argMin(t.SpanAttributes, ${rootOrder}) AS SpanAttributes,
		min(t.Timestamp) AS Timestamp,
		toString(
			greatest(
				toInt64(0),
				toUnixTimestamp64Nano(max(addNanoseconds(t.Timestamp, toInt64(t.Duration)))) -
				toUnixTimestamp64Nano(min(t.Timestamp))
			)
		) AS Duration,
		if(countIf(t.StatusCode IN ${TRACE_ERROR_STATUS}) > 0, 'STATUS_CODE_ERROR', argMin(t.StatusCode, ${rootOrder})) AS StatusCode,
		argMaxIf(t.StatusMessage, t.Timestamp, notEmpty(t.StatusMessage)) AS StatusMessage,
		CAST(count() AS INTEGER) AS SpanCount,
		CAST(countIf(t.StatusCode IN ${TRACE_ERROR_STATUS}) AS INTEGER) AS ErrorCount
	FROM ${scope.table} AS t
	INNER JOIN page AS p ON t.TraceId = p.TraceId
	WHERE ${timeWhere}
	GROUP BY t.TraceId, p.TraceStart
	ORDER BY p.TraceStart ${direction}`;

	const { data, err } = await queryScopedTracesSql(query, scope, params.databaseConfigId, readOptions(params, bound));
	return {
		err,
		records: data,
		total: (dataTotal as any[])?.[0]?.total || 0,
	};
}

/**
 * Trace volume per bucket, in the reader's zone.
 *
 * Each trace is counted once, in the bucket where it starts, as the list
 * places it. Counting distinct trace ids per span bucket put a trace whose
 * spans cross a bucket boundary in both buckets, so the chart's total was
 * more than the number of traces listed. `avgDuration` is the mean trace
 * duration; cost and tokens are the trace's span sums.
 */
export async function getTraceSummarySeries(params: MetricParams) {
	const scope = await traceReadScope(params.databaseConfigId);
	const bucket = getSummaryBucket(params);
	const labelFormat = bucketLabelFormat(bucket);
	const zone = metricZone(params);
	const bound: Record<string, unknown> = {};
	const where = traceViewWhere(scope, params, bound);
	const query = `SELECT
		formatDateTime(DATE_TRUNC('${bucket}', TraceStart, '${zone}'), '${labelFormat}', '${zone}') AS label,
		CAST(count() AS INTEGER) AS count,
		CAST(avg(TraceDurationNs) * 1e-9 AS FLOAT) AS avgDuration,
		CAST(SUM(TraceCost) AS FLOAT) AS cost,
		CAST(SUM(TraceTokens) AS INTEGER) AS tokens
		FROM (
			SELECT
				TraceId,
				min(Timestamp) AS TraceStart,
				greatest(
					toInt64(0),
					toUnixTimestamp64Nano(max(addNanoseconds(Timestamp, toInt64(Duration)))) -
					toUnixTimestamp64Nano(min(Timestamp))
				) AS TraceDurationNs,
				SUM(toFloat64OrZero(SpanAttributes['gen_ai.usage.cost'])) AS TraceCost,
				SUM(toInt64OrZero(SpanAttributes['gen_ai.usage.total_tokens'])) AS TraceTokens
			FROM ${scope.table}
			WHERE ${where}
			GROUP BY TraceId
		)
		GROUP BY label
		ORDER BY min(TraceStart)`;
	const { data, err } = await queryScopedTracesSql(query, scope, params.databaseConfigId, readOptions(params, bound));
	const buckets = (data as Record<string, unknown>[]) || [];
	return {
		err,
		bucket,
		buckets,
		total: buckets.reduce((sum, row) => sum + Number(row.count || 0), 0),
		peak: buckets.reduce((max, row) => Math.max(max, Number(row.count || 0)), 0),
		freshness: "live" as const,
		truncated: false,
	};
}

export async function getRequestViaSpanId(spanId: string, databaseConfigId?: string) {
	const scope = await traceReadScope(databaseConfigId);
	const safeSpanId = escapeClickHouseString(String(spanId ?? ""));
	const query = `SELECT *	FROM ${scope.table} 
		WHERE ${scopedWhere(scope, `SpanId='${safeSpanId}'`)}`;

	const { data, err } = await queryScopedTracesSql(
		query,
		scope,
		databaseConfigId
	);
	return {
		err,
		record: (data as unknown[])?.[0],
	};
}

export async function getRequestViaTraceId(traceId: string, databaseConfigId?: string) {
	const scope = await traceReadScope(databaseConfigId);
	const safeTraceId = escapeClickHouseString(String(traceId ?? ""));
	const query = `SELECT *	FROM ${scope.table} WHERE ${scopedWhere(scope, `${getTraceMappingKeyFullPath(
		"id"
	)}='${safeTraceId}'`)}`;

	const { data, err } = await queryScopedTracesSql(
		query,
		scope,
		databaseConfigId
	);
	return {
		err,
		record: (data as unknown[])?.[0],
	};
}

export async function getHeirarchyViaSpanId(spanId: string, databaseConfigId?: string) {
	const scope = await traceReadScope(databaseConfigId);
	// Step 1: resolve the source span. We need:
	//   - TraceId (the usual "show every span in the trace" path)
	//   - coding_agent.session.id (so coding-agent sessions whose CLI
	//     emitted multiple independent traces still render as one
	//     conversation)
	//   - coding_agent.agent.parent_id (resource attr, set on subagent
	//     hooks). When this is set, the chat we should display is the
	//     PARENT's chat — fold this subagent's spans into the parent
	//     trace, and union with the parent's own session_id, and with
	//     all sibling subagents.
	const safeSpanId = escapeClickHouseString(String(spanId ?? ""));
	const sourceSpanQuery = `
		SELECT
			TraceId,
			SpanAttributes['coding_agent.session.id'] AS CodingSessionId,
			coalesce(
				nullIf(ResourceAttributes['coding_agent.agent.parent_id'], ''),
				nullIf(SpanAttributes['coding_agent.agent.parent_id'], '')
			) AS CodingParentId
		FROM ${scope.table}
		WHERE ${scopedWhere(scope, `SpanId = '${safeSpanId}'`)}
		LIMIT 1`;

	const { data: sourceData, err: sourceErr } = await queryScopedTracesSql(
		sourceSpanQuery,
		scope,
		databaseConfigId
	);

	if (sourceErr || !Array.isArray(sourceData) || sourceData.length === 0) {
		return { err: "Span not found", record: {} };
	}

	const traceId = sourceData[0].TraceId as string | undefined;
	const ownSessionId = (sourceData[0].CodingSessionId || "") as string;
	const parentId = (sourceData[0].CodingParentId || "") as string;
	// The chat id we display is the parent's id when the source span
	// is a subagent's; otherwise it's the source span's own session.
	const codingSessionId = parentId || ownSessionId;
	if (!traceId && !codingSessionId) {
		return { err: "TraceId not found for span", record: {} };
	}

	// Step 2: fetch every span we care about. For coding-agent sessions
	// we union three sources:
	//   - this trace (TraceId match — same hook invocation)
	//   - all spans whose own session_id == chat id (the parent's own
	//     spans when we opened from a subagent, or any spans that
	//     share the chat id directly)
	//   - all subagent spans pointing at this chat id (resource OR
	//     span attribute parent_id match — folds subagents into the
	//     parent's chat thread regardless of which session emitted them)
	const safeTraceId = escapeClickHouseString(String(traceId ?? ""));
	const filterClause = codingSessionId
		? `(${getTraceMappingKeyFullPath(
				"id"
			)} = '${safeTraceId}' OR SpanAttributes['coding_agent.session.id'] = '${escapeClickHouseString(codingSessionId)}' OR ResourceAttributes['coding_agent.agent.parent_id'] = '${escapeClickHouseString(codingSessionId)}' OR SpanAttributes['coding_agent.agent.parent_id'] = '${escapeClickHouseString(codingSessionId)}')`
		: `${getTraceMappingKeyFullPath("id")} = '${safeTraceId}'`;

	// Span columns shared by the hierarchy SELECT. Coding-agent sessions
	// can exceed a few thousand spans (tool noise); a naive
	// `ORDER BY Timestamp ASC LIMIT 5000` kept the *oldest* slice and
	// dropped recent user prompts / assistant replies from Chat view.
	// For coding sessions we:
	//   1. take the newest window (DESC + limit),
	//   2. UNION any prompt/response-bearing turns so Chat never loses
	//      conversation turns that fell outside that window,
	//   3. re-sort ascending in JS before building the tree.
	const spanSelectColumns = `
			${getTraceMappingKeyFullPath("id")},
			${getTraceMappingKeyFullPath("parentSpanId")},
			${getTraceMappingKeyFullPath("spanId")},
			${getTraceMappingKeyFullPath("spanName")},
			${getTraceMappingKeyFullPath("requestDuration")},
			toFloat64OrZero(SpanAttributes['${getTraceMappingKeyFullPath("cost")}']) AS Cost,
			Timestamp,
			StatusCode,
			StatusMessage,
			ServiceName,
			SpanKind,
			TraceState,
			ScopeName,
			ScopeVersion,
			SpanAttributes,
			ResourceAttributes,
			Events,
			Links`;

	const allSpansQuery = codingSessionId
		? `
		SELECT * FROM (
			SELECT ${spanSelectColumns}
			FROM ${scope.table}
			WHERE ${scopedWhere(scope, filterClause)}
			ORDER BY Timestamp DESC
			LIMIT 8000
		)
		UNION DISTINCT
		SELECT * FROM (
			SELECT ${spanSelectColumns}
			FROM ${scope.table}
			WHERE ${scopedWhere(scope, filterClause)}
			  AND (
				notEmpty(SpanAttributes['gen_ai.input.messages'])
				OR notEmpty(SpanAttributes['gen_ai.output.messages'])
				OR SpanAttributes['coding_agent.llm.turn.kind'] IN ('prompt', 'response', 'thought', 'user_prompt', 'assistant_only')
			  )
			ORDER BY Timestamp DESC
			LIMIT 2000
		)
		`
		: `
		SELECT ${spanSelectColumns}
		FROM ${scope.table}
		WHERE ${scopedWhere(scope, filterClause)}
		ORDER BY Timestamp ASC
		LIMIT 5000`;

	const { data: allSpansRaw, err: allSpansErr } = await queryScopedTracesSql(
		allSpansQuery,
		scope,
		databaseConfigId
	);

	const allSpans = Array.isArray(allSpansRaw)
		? codingSessionId
			? [...allSpansRaw].sort((a: any, b: any) => {
					const ta = a?.Timestamp ? new Date(a.Timestamp).getTime() : 0;
					const tb = b?.Timestamp ? new Date(b.Timestamp).getTime() : 0;
					return ta - tb;
				})
			: allSpansRaw
		: allSpansRaw;

	if (allSpansErr || !Array.isArray(allSpans) || allSpans.length === 0) {
		return { err: "Failed to fetch trace spans", record: {} };
	}

	// Step 3: Build the hierarchy tree in JS.
	// - For coding-agent sessions, prefer the explicit `coding_agent.session`
	//   span as the root (synthesizing one if absent), then attach every
	//   other span as a child. This works whether the CLI emitted one
	//   shared TraceId or many independent traces.
	// - For other traces, fall back to the regular ParentSpanId-based
	//   buildHierarchy.
	if (codingSessionId) {
		const heirarchy = buildCodingSessionHierarchy(
			allSpans as any[],
			codingSessionId
		);
		if (!heirarchy) {
			return { err: "Error building hierarchy", record: {} };
		}
		return { err: null, record: heirarchy };
	}

	const heirarchy = buildHierarchy(allSpans as any[]);

	if (!heirarchy) {
		return { err: "Error building hierarchy", record: {} };
	}

	return { err: null, record: heirarchy };
}

/**
 * Coding-agent sessions span ≥ 1 trace because each hook invocation
 * historically produced its own trace. The session-detail UI needs a
 * single tree, so we synthesize one:
 *   - prefer the `coding_agent.session` span as the root when present,
 *   - otherwise mint a synthetic root node carrying the session id,
 *   - attach every other span as a direct child of the root.
 *
 * We deliberately don't try to honor ParentSpanId across traces — the
 * chat view flattens the tree anyway, and the timeline / tree views
 * still get a clean chronological list.
 */
function buildCodingSessionHierarchy(spans: any[], sessionId: string) {
	if (spans.length === 0) return null;
	const sessionSpan = spans.find(
		(s) => s.SpanName === "coding_agent.session"
	);
	const earliest = spans.reduce((acc, s) => {
		const ts = s.Timestamp ? new Date(s.Timestamp).getTime() : 0;
		const accTs = acc?.Timestamp ? new Date(acc.Timestamp).getTime() : 0;
		return !acc || ts < accTs ? s : acc;
	}, undefined as any);
	// Whole-session wall-clock duration, mirroring `getCodingSessionDigest`'s
	// `greatest(reported coding_agent.session.duration_ms, max(start) - min(start))`.
	// The raw `coding_agent.session` span Duration is unreliable (frequently 0,
	// or just one hook invocation's slice), which is why the root node's time
	// didn't match the detail header's session Duration. We recompute it here so
	// the tree/timeline/graph root reflects the full session and matches the
	// header. The header itself sources its value from `sessionDigest`, so this
	// override is display-only for the hierarchy and can't regress it.
	const sessionDurationNs = (() => {
		let minTs = Number.POSITIVE_INFINITY;
		let maxTs = Number.NEGATIVE_INFINITY;
		let reportedMs = 0;
		for (const s of spans) {
			const ts = s.Timestamp ? new Date(s.Timestamp).getTime() : NaN;
			if (Number.isFinite(ts)) {
				if (ts < minTs) minTs = ts;
				if (ts > maxTs) maxTs = ts;
			}
			const reported = Number(
				s?.SpanAttributes?.[CODING_AGENT_ATTR.sessionDurationMs] || 0
			);
			if (Number.isFinite(reported) && reported > reportedMs) {
				reportedMs = reported;
			}
		}
		const wallClockMs =
			Number.isFinite(minTs) && Number.isFinite(maxTs) ? maxTs - minTs : 0;
		// ms → ns: `Duration` is nanoseconds (requestDuration offset is 1e-9).
		return Math.max(reportedMs, wallClockMs, 0) * 1e6;
	})();
	const root = sessionSpan
		? { ...sessionSpan, Duration: sessionDurationNs, children: [] as any[] }
		: {
				SpanId: `${SYNTHETIC_SPAN_ID_PREFIX}${sessionId}`,
				ParentSpanId: "",
				SpanName: "coding_agent.session",
				TraceId: earliest?.TraceId || "",
				Timestamp: earliest?.Timestamp || "",
				Duration: sessionDurationNs,
				Cost: 0,
				StatusCode: "",
				SpanAttributes: {
					"coding_agent.session.id": sessionId,
				},
				ResourceAttributes: earliest?.ResourceAttributes || {},
				children: [] as any[],
			};
	const sorted = [...spans].sort((a, b) => {
		const ta = a.Timestamp ? new Date(a.Timestamp).getTime() : 0;
		const tb = b.Timestamp ? new Date(b.Timestamp).getTime() : 0;
		return ta - tb;
	});
	for (const span of sorted) {
		if (span.SpanId === root.SpanId) continue;
		root.children.push({ ...span, children: [] });
	}
	return root;
}

export async function getRequestExist(databaseConfigId?: string) {
	const scope = await traceReadScope(databaseConfigId);
	const query = `SELECT COUNT(*) AS total_requests FROM ${scope.table} WHERE ${scope.where}`;
	return queryScopedTracesSql(query, scope, databaseConfigId);
}

type AttributeKeysResult = {
	err?: unknown;
	spanAttributeKeys: string[];
	resourceAttributeKeys: string[];
};

/**
 * SHIELD: the keys table, filled on insert by materialized views, answers in
 * a few rows what a mapKeys() scan of otel_traces answers in a pass over the
 * window. Null when it cannot answer — not yet migrated, or nothing recorded
 * for this source — and the scan below takes over.
 */
async function attributeKeysFromTable(
	params: MetricParams,
	scope: Awaited<ReturnType<typeof traceReadScope>>
): Promise<AttributeKeysResult | null> {
	const table = attributeKeysTableFor(scope.table);
	const selected = params.selectedConfig || {};
	const services: string[] = [
		...(Array.isArray(selected.services) ? selected.services : []),
		...(Array.isArray(selected.serviceNames) ? selected.serviceNames : []),
	].map(String);
	const start = params.timeLimit?.start;
	const sinceDate = start ? new Date(start as string | Date) : null;
	const since = sinceDate && !Number.isNaN(sinceDate.getTime()) ? sinceDate.toISOString() : undefined;

	const [spanResult, resourceResult] = await Promise.all([
		queryScopedTracesSql(
			attributeKeysQuery({ table, signal: "traces", scope: "span", services, since }),
			scope,
			params.databaseConfigId
		),
		queryScopedTracesSql(
			attributeKeysQuery({ table, signal: "traces", scope: "resource", services, since }),
			scope,
			params.databaseConfigId
		),
	]);
	if (spanResult.err || resourceResult.err) return null;
	const spanAttributeKeys = ((spanResult.data as { key: string }[] | undefined) ?? []).map((r) => r.key);
	const resourceAttributeKeys = ((resourceResult.data as { key: string }[] | undefined) ?? []).map((r) => r.key);
	if (!spanAttributeKeys.length && !resourceAttributeKeys.length) return null;
	return { err: null, spanAttributeKeys, resourceAttributeKeys };
}

export async function getAttributeKeys(params: MetricParams): Promise<AttributeKeysResult> {
	const scope = await traceReadScope(params.databaseConfigId);
	const fromTable = await attributeKeysFromTable(params, scope);
	if (fromTable) return fromTable;

	const spanKeysQuery = `
		SELECT DISTINCT arrayJoin(mapKeys(SpanAttributes)) AS key
		FROM ${scope.table}
		WHERE ${scopedWhere(scope, getFilterWhereCondition(params, true))}
		ORDER BY key
		LIMIT 500
	`;

	const resourceKeysQuery = `
		SELECT DISTINCT arrayJoin(mapKeys(ResourceAttributes)) AS key
		FROM ${scope.table}
		WHERE ${scopedWhere(scope, getFilterWhereCondition(params, true))}
		ORDER BY key
		LIMIT 500
	`;

	const [spanResult, resourceResult] = await Promise.all([
		queryScopedTracesSql(spanKeysQuery, scope, params.databaseConfigId),
		queryScopedTracesSql(resourceKeysQuery, scope, params.databaseConfigId),
	]);

	return {
		err: spanResult.err || resourceResult.err,
		spanAttributeKeys: (spanResult.data as { key: string }[] | undefined)?.map((r) => r.key) ?? [],
		resourceAttributeKeys: (resourceResult.data as { key: string }[] | undefined)?.map((r) => r.key) ?? [],
	};
}

export async function getGroupedRequests(params: MetricParams, groupBy: string) {
	const scope = await traceReadScope(params.databaseConfigId);
	const expr = getGroupByExpression(groupBy);
	if (!expr) {
		return {
			err: "Invalid groupBy value",
			data: [],
		};
	}
	// SHIELD: by model, provider or application, the derived series carry
	// count, tokens, cost and latency already summed.
	const fromMetrics = await groupedRequestsFromMetrics(params, scope.table, groupBy, (q) =>
		queryScopedTracesSql(q, scope, params.databaseConfigId)
	);
	if (fromMetrics) return fromMetrics;
	const query = `
		SELECT
			${expr} AS group_value,
			CAST(COUNT(*) AS INTEGER) AS count,
			CAST(SUM(toFloat64OrZero(SpanAttributes['gen_ai.usage.cost'])) AS FLOAT) AS total_cost,
			CAST(SUM(toInt64OrZero(SpanAttributes['gen_ai.usage.total_tokens'])) AS INTEGER) AS total_tokens,
			CAST(AVG(Duration) * 1e-9 AS FLOAT) AS avg_duration_seconds
		FROM ${scope.table}
		WHERE ${scopedWhere(scope, getFilterWhereCondition(params, true))}
		GROUP BY group_value
		ORDER BY count DESC
	`;
	return queryScopedTracesSql(query, scope, params.databaseConfigId);
}
