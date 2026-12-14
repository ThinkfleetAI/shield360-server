/**
 * Traces read facade — the choke point for Telemetry list/detail/hierarchy.
 *
 * Every source, including built-in ClickHouse, resolves through the shared
 * signal facade and executes the DataSourceAdapter contract.
 */

import type { MetricParams } from "@/lib/platform/common";
import { isMissingTable, isQueryLimitError } from "@/lib/platform/clickhouse/errors";
import { getSummaryBucket } from "@/lib/platform/observability";
import { buildHierarchy, missingParentSpans } from "@/helpers/server/trace";
import { getFilterPreviousParams } from "@/helpers/server/platform";
import { metricParamsToShield360Query } from "@/lib/platform/connectors/datasource/clickhouse/query-map";
import { denormalizeSpanToTraceRow } from "@/lib/platform/connectors/datasource/clickhouse/normalize";
import type {
	DataSourceAdapter,
	NormalizedSpan,
	Shield360Query,
	TraceHierarchyPage,
} from "@/lib/platform/connectors/datasource/types";
import { UnsupportedCapabilityError } from "@/lib/platform/connectors/datasource/types";
import {
	intervalFromTimeRange,
	planAndAggregateSpans,
	planAndSpanTimeSeries,
} from "@/lib/platform/connectors/datasource/query-planner";
import {
	resolveSignalReadContext,
	rethrowIfSourceFailure,
} from "@/lib/platform/connectors/datasource/facade";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { AdapterError } from "@openplait/adapter-sdk";
import { pickRootSpan } from "@/lib/platform/connectors/datasource/graph/sample-fetch";
import { normalizeOtlpId } from "@/lib/platform/connectors/datasource/otlp-json";
import {
	GENERATION_HEALTH_SAMPLE_MAX,
	GENERATION_HEALTH_SAMPLE_TRACES,
	listedSpansMatchingGenerationHealth,
	uniqueTraceCount,
} from "@/lib/platform/generation-health/classify";
import {
	detectAgentLoops,
	listedSpansMatchingAgentLoop,
	loopGroupIdentity,
	loopHitsByTraceId,
	spanLoopAttrs,
	worstLoop,
} from "@/lib/platform/agent-loop/classify";
import { mapPool } from "@/lib/platform/connectors/datasource/graph/map-pool";
import { getTraceSummaries, getTraceSummarySeries } from "@/lib/platform/request";
import { rawRetentionMs } from "@/lib/platform/otlp/retention";
import type { HierarchyMeta } from "@/lib/platform/traces/hierarchy-notes";

async function resolveTracesAdapter(sourceId?: string, environment?: string) {
	const { adapter, descriptor } = await resolveSignalReadContext("traces", {
		sourceId,
		environment,
	});
	consoleLog("[traces] resolved read adapter", {
		sourceId: sourceId || null,
		environment: environment || null,
		descriptorId: descriptor.id,
		type: descriptor.type,
		isBuiltIn: descriptor.isBuiltIn,
	});
	// SHIELD: read the traces table's TTL (cached) so the planner clamps a
	// window to what the table actually keeps (otlp/retention.ts).
	if (descriptor.type === "clickhouse") await rawRetentionMs(descriptor.dbConfigId);
	return { adapter, descriptor };
}

/** Drop the synthetic ClickHouse "default" environment when querying Tempo. */
function externalTraceQuery(params: MetricParams, opts?: { aiSelector?: boolean }) {
	const query = metricParamsToShield360Query(params, "traces", opts);
	const filters = query.filters?.filter((filter) => {
		if (filter.target !== "attribute" || filter.key !== "deployment.environment") {
			return true;
		}
		const values = Array.isArray(filter.value) ? filter.value : [filter.value];
		return !(values.length === 1 && String(values[0]) === "default");
	});
	return { ...query, filters: filters?.length ? filters : undefined };
}

function usesSqlIssueFilters(descriptor: { isBuiltIn: boolean; type: string }) {
	return descriptor.isBuiltIn || descriptor.type === "clickhouse";
}

function needsSampledIssueList(query: Shield360Query): boolean {
	return Boolean(query.generationHealth?.length || query.agentLoop);
}

function applyInProcessIssueFilters(
	spans: NormalizedSpan[],
	query: Shield360Query
): NormalizedSpan[] {
	const health = query.generationHealth || [];
	if (query.agentLoop && health.length) {
		const looping = loopHitsByTraceId(spans);
		return listedSpansMatchingGenerationHealth(spans, health).filter((span) =>
			looping.has(span.traceId)
		);
	}
	if (query.agentLoop) return listedSpansMatchingAgentLoop(spans, true);
	if (health.length) {
		return listedSpansMatchingGenerationHealth(spans, health);
	}
	return spans;
}

function withLoopHits(
	records: Record<string, unknown>[],
	spans: NormalizedSpan[]
): Record<string, unknown>[] {
	const hits = loopHitsByTraceId(spans);
	if (!hits.size) return records;
	return records.map((row) => {
		const id = String(row.TraceId || "").trim();
		const hit = (id && hits.get(id)) || undefined;
		return hit ? { ...row, agentLoop: hit } : row;
	});
}

function attachLoopToRow(
	row: Record<string, unknown>,
	spans: NormalizedSpan[]
): Record<string, unknown> {
	const hit = worstLoop(detectAgentLoops(spans));
	return hit ? { ...row, agentLoop: hit } : row;
}

/** Tempo Explore rows reuse TraceId as SpanId and carry no attributes. */
function isTraceSummaryRow(span: NormalizedSpan): boolean {
	const attrs = span.spanAttributes || {};
	return (
		Boolean(span.traceId) &&
		span.spanId === span.traceId &&
		Object.keys(attrs).length === 0
	);
}

async function treesForListedTraces(
	adapter: DataSourceAdapter,
	listed: NormalizedSpan[]
): Promise<NormalizedSpan[]> {
	if (!listed.length || typeof adapter.getTraceSpans !== "function") {
		return listed;
	}
	const ids = Array.from(
		new Set(listed.map((span) => String(span.traceId || "").trim()).filter(Boolean))
	);
	const trees = await mapPool(ids, 4, async (traceId) => {
		try {
			const tree = await adapter.getTraceSpans!(traceId);
			return tree.length ? tree : [];
		} catch {
			return [];
		}
	});
	const spans = trees.flat();
	return spans.length ? spans : listed;
}

const DETAIL_LOOP_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

async function attachLoopForDetail(
	adapter: DataSourceAdapter,
	descriptor: { isBuiltIn: boolean; type: string; dbConfigId?: string },
	row: Record<string, unknown>,
	spans: NormalizedSpan[]
): Promise<Record<string, unknown>> {
	const fromTree = attachLoopToRow(row, spans);
	if (fromTree.agentLoop) return fromTree;

	const traceId = String(row.TraceId || spans[0]?.traceId || "").trim();
	if (usesSqlIssueFilters(descriptor) && traceId) {
		try {
			const { getFilterWhereCondition } = await import(
				"@/helpers/server/platform"
			);
			const { fetchLoopHitsByTraceIds } = await import(
				"@/lib/platform/agent-loop/clickhouse"
			);
			const timestamp = String(row.Timestamp || spans[0]?.timestamp || "");
			const at = timestamp ? new Date(timestamp) : new Date();
			const start = new Date(at.getTime() - DETAIL_LOOP_LOOKBACK_MS);
			const end = new Date(at.getTime() + 60 * 60 * 1000);
			const baseWhere = getFilterWhereCondition(
				{
					timeLimit: {
						start: start.toISOString(),
						end: end.toISOString(),
						type: "CUSTOM",
					},
					databaseConfigId: descriptor.dbConfigId,
					selectedConfig: {},
				} as MetricParams,
				true
			);
			const hits = await fetchLoopHitsByTraceIds(
				baseWhere,
				[traceId],
				descriptor.dbConfigId
			);
			const hit = hits.get(traceId);
			if (hit) return { ...row, agentLoop: hit };
		} catch {
			// Detail still renders without the loop note.
		}
		return row;
	}

	const identity = loopGroupIdentity(
		spanLoopAttrs(spans.find((span) => span.spanId === row.SpanId) || spans[0] || {})
	);
	if (!identity || typeof adapter.sampleTracesForGraph !== "function") {
		return row;
	}
	try {
		const timestamp = String(row.Timestamp || spans[0]?.timestamp || "");
		const at = timestamp ? new Date(timestamp) : new Date();
		const extra = await adapter.sampleTracesForGraph(
			{
				signal: "traces",
				timeRange: {
					start: new Date(at.getTime() - DETAIL_LOOP_LOOKBACK_MS),
					end: new Date(at.getTime() + 60 * 60 * 1000),
				},
				aiSelector: false,
				filters: [
					{
						target: "attribute",
						scope: "span",
						key: identity.key,
						op: "eq",
						value: identity.value,
					},
				],
				limit: 50,
			},
			50
		);
		return attachLoopToRow(row, extra.length ? extra : spans);
	} catch {
		return row;
	}
}

async function listedSpansForIssueSample(
	adapter: DataSourceAdapter,
	listed: NormalizedSpan[],
	query: Shield360Query
): Promise<NormalizedSpan[]> {
	if (!listed.length) return [];
	if (applyInProcessIssueFilters(listed, query).length) return listed;
	if (typeof adapter.getTraceSpans !== "function") return listed;
	const seen = new Set<string>();
	const trees: NormalizedSpan[] = [];
	for (const row of listed) {
		const traceId = String(row.traceId || "").trim();
		if (!traceId || seen.has(traceId)) continue;
		seen.add(traceId);
		const tree = await adapter.getTraceSpans(traceId);
		if (tree.length) trees.push(...tree);
		else trees.push(row);
	}
	return trees;
}

async function collectMatchingIssueRows(
	fetchSpans: (budget: number) => Promise<NormalizedSpan[]>,
	query: Shield360Query,
	needed: number
): Promise<{ matched: NormalizedSpan[]; sampled: NormalizedSpan[]; truncated: boolean }> {
	let budget = Math.max(GENERATION_HEALTH_SAMPLE_TRACES, needed);
	let matched: NormalizedSpan[] = [];
	let sampled: NormalizedSpan[] = [];
	let truncated = false;
	while (budget <= GENERATION_HEALTH_SAMPLE_MAX) {
		sampled = await fetchSpans(budget);
		matched = applyInProcessIssueFilters(sampled, query);
		const unique = uniqueTraceCount(sampled);
		truncated = unique >= budget;
		if (matched.length >= needed || !truncated) break;
		const next = Math.min(budget * 2, GENERATION_HEALTH_SAMPLE_MAX);
		if (next <= budget) break;
		budget = next;
	}
	return { matched, sampled, truncated };
}

function sampledIssueListResult(
	matched: NormalizedSpan[],
	sampled: NormalizedSpan[],
	offset: number,
	pageSize: number,
	truncated: boolean
) {
	const page = matched.slice(offset, offset + pageSize);
	const total = truncated
		? Math.max(
				matched.length,
				offset + page.length + (page.length === pageSize ? 1 : 0)
			)
		: matched.length;
	return {
		err: null,
		records: withLoopHits(
			page.map((row) => denormalizeSpanToTraceRow(row)),
			sampled
		),
		total,
		freshness: "sampled" as const,
	};
}

async function listSampledIssueRecords(
	adapter: DataSourceAdapter,
	query: Shield360Query,
	params: MetricParams
) {
	const pageSize = Math.min(params.limit || 25, GENERATION_HEALTH_SAMPLE_MAX);
	const offset = Math.max(0, params.offset || 0);
	const needed = offset + pageSize;
	if (typeof adapter.sampleTracesForGraph === "function") {
		try {
			const { matched, sampled, truncated } = await collectMatchingIssueRows(
				(budget) => adapter.sampleTracesForGraph!(query, budget),
				query,
				needed
			);
			return sampledIssueListResult(matched, sampled, offset, pageSize, truncated);
		} catch (err) {
			if (!(err instanceof UnsupportedCapabilityError)) throw err;
		}
	}
	const { matched, sampled, truncated } = await collectMatchingIssueRows(
		async (budget) => {
			const frame = await adapter.listSpans({
				...query,
				limit: budget,
				offset: 0,
			});
			return listedSpansForIssueSample(adapter, frame.rows || [], query);
		},
		query,
		needed
	);
	return sampledIssueListResult(matched, sampled, offset, pageSize, truncated);
}

async function attachClickHouseLoopHits(
	params: MetricParams,
	records: Record<string, unknown>[]
): Promise<Record<string, unknown>[]> {
	const ids = Array.from(
		new Set(
			records
				.map((row) => String(row.TraceId || "").trim())
				.filter(Boolean)
		)
	);
	if (!ids.length) return records;
	try {
		const { getFilterWhereCondition } = await import(
			"@/helpers/server/platform"
		);
		const { fetchLoopHitsByTraceIds } = await import(
			"@/lib/platform/agent-loop/clickhouse"
		);
		const selectedConfig = { ...(params.selectedConfig || {}) };
		delete selectedConfig.agentLoop;
		delete selectedConfig.generationHealth;
		const baseWhere = getFilterWhereCondition(
			{ ...params, selectedConfig },
			true
		);
		const hits = await fetchLoopHitsByTraceIds(
			baseWhere,
			ids,
			params.databaseConfigId
		);
		if (!hits.size) return records;
		return records.map((row) => {
			const hit = hits.get(String(row.TraceId || "").trim());
			return hit ? { ...row, agentLoop: hit } : row;
		});
	} catch {
		return records;
	}
}

function asErrorMessage(err: unknown): string {
	if (err instanceof UnsupportedCapabilityError) return err.message;
	// SHIELD: a per-query cap is a range too large, said plainly; never the engine's text.
	if (isQueryLimitError(err)) return getMessage().QUERY_RANGE_TOO_LARGE;
	if (err instanceof AdapterError) {
		const body = err.details?.body;
		if (typeof body === "string" && body.trim()) {
			// Tempo's response body contains the actionable parser/range reason;
			// auth headers are never included in OpenPlait error details.
			return `${err.message} ${body.trim().slice(0, 500)}`;
		}
	}
	if (err instanceof Error) return err.message;
	return typeof err === "string" ? err : getMessage().WIDGET_RUN_FAILED;
}

/**
 * List spans for the Telemetry table (same shape as `getRequests`).
 *
 * `hydrateTrees` downloads a Tempo search hit's full trace so loop badges can
 * be attached. The trace-level list turns that off: Tempo summaries are
 * already one row per trace, and a second download belongs on detail open.
 */
export async function listTraceRecords(
	params: MetricParams,
	// SHIELD: unified explore — `count: false` skips the total, which a merged list does not show;
	// `loops: false` skips the stuck-tool-loop badges, a window-wide scan the merged list never shows.
	opts?: { hydrateTrees?: boolean; count?: boolean; loops?: boolean }
) {
	const { adapter, descriptor } = await resolveTracesAdapter(params.sourceId, params.environment);

	try {
		const query = externalTraceQuery(params, { aiSelector: false });
		if (needsSampledIssueList(query) && !usesSqlIssueFilters(descriptor)) {
			return await listSampledIssueRecords(adapter, query, params);
		}
		// Interactive lists always query the selected adapter directly. Sampling
		// caches are reserved for aggregate/intelligence computation.
		// Run list + count in parallel: Tempo/Jaeger count paths are often
		// cheaper (search summaries) and must not wait on full-trace downloads.
		const countPromise = adapter.countTraces && opts?.count !== false
			? adapter.countTraces(query).catch(() => null)
			: Promise.resolve(null);
		const [frame, count] = await Promise.all([
			adapter.listSpans(query),
			countPromise,
		]);
		const spans = frame.rows || [];
		const truncated =
			!!frame.meta?.truncated || spans.length >= (params.limit || 25);
		let records = spans.map((row) => denormalizeSpanToTraceRow(row));
		if (opts?.loops === false) {
			// The caller shows no loop badges.
		} else if (usesSqlIssueFilters(descriptor)) {
			records = await attachClickHouseLoopHits(
				{
					...params,
					databaseConfigId:
						params.databaseConfigId || descriptor.dbConfigId,
				},
				records
			);
		} else if (opts?.hydrateTrees !== false && spans.some(isTraceSummaryRow)) {
			const trees = await treesForListedTraces(adapter, spans);
			records = withLoopHits(records, trees);
		} else {
			records = withLoopHits(records, spans);
		}
		let total = truncated
			? records.length + (params.offset || 0) + 1
			: records.length + (params.offset || 0);
		let totalIsSampled = true;
		if (count) {
			total = count.total;
			totalIsSampled = count.truncated;
		} else if (typeof frame.meta?.rowsScanned === "number") {
			total = frame.meta.rowsScanned;
			totalIsSampled = false;
		}
		consoleLog("[traces] external list result", {
			descriptorId: descriptor.id,
			type: descriptor.type,
			spanCount: spans.length,
			recordCount: records.length,
			truncated,
			total,
			totalIsSampled,
		});
		return {
			err: null,
			records,
			total,
			freshness: totalIsSampled ? ("sampled" as const) : ("live" as const),
			// SHIELD: lets the next page continue from this one (request/list-page.ts).
			nextCursor: frame.meta?.nextCursor ?? null,
		};
	} catch (err) {
		rethrowIfSourceFailure(err);
		// A tenant that has never received a trace has no `otel_traces` — the
		// exporter creates it on first write. That is an empty Telemetry page,
		// not a failure, and showing them a database error instead reads as a
		// broken product on the day they sign up.
		if (isMissingTable(err)) {
			return { err: null, records: [], total: 0, freshness: "live" as const };
		}
		return { err: asErrorMessage(err) };
	}
}

function applyListedTraceSummary(row: Record<string, unknown>) {
	const next = { ...row };
	if (row.TraceStart) next.Timestamp = row.TraceStart;
	if (row.TraceDurationNs != null) next.Duration = String(row.TraceDurationNs);
	if (row.TraceStatusCode) next.StatusCode = row.TraceStatusCode;
	return next;
}

/**
 * One row per trace, with a representative span for the existing detail route.
 *
 * ClickHouse pages trace ids in SQL. Other sources already list one row per
 * trace (Tempo search summaries, Jaeger roots). Jaeger stamps `traceSummary`
 * from the tree it loaded to pick that root. This does not call
 * `getTraceSpans`: a span-oriented page cannot be re-paginated into traces,
 * and Tempo keeps full trees for the detail open.
 */
export async function listTraceSummaries(params: MetricParams) {
	const { descriptor } = await resolveTracesAdapter(params.sourceId, params.environment);
	if (usesSqlIssueFilters(descriptor)) {
		const result = await getTraceSummaries({
			...params,
			databaseConfigId: params.databaseConfigId || descriptor.dbConfigId,
		});
		// SHIELD: no otel_traces yet is an empty page, as in listTraceRecords.
		if (result.err && isMissingTable(result.err)) {
			return { err: null, records: [], total: 0, freshness: "live" as const };
		}
		return result;
	}

	const listed = await listTraceRecords(params, { hydrateTrees: false });
	if (listed.err || !listed.records) return listed;
	const seen = new Set<string>();
	const records: Record<string, unknown>[] = [];
	for (const row of listed.records) {
		const traceId = String(row.TraceId || "");
		if (traceId) {
			if (seen.has(traceId)) continue;
			seen.add(traceId);
		}
		records.push(applyListedTraceSummary(row));
	}
	return { ...listed, records };
}

/**
 * Tempo list rows reuse `traceId` as `spanId` because search summaries have no
 * cheap real span id. Treat that sentinel as "open the trace root".
 */
function findSpanInTrace(
	spans: NormalizedSpan[],
	spanId: string,
	traceId: string
): NormalizedSpan | null {
	const wantedSpan = normalizeOtlpId(spanId) || spanId;
	const wantedTrace = normalizeOtlpId(traceId) || traceId;
	const exact =
		spans.find((span) => (normalizeOtlpId(span.spanId) || span.spanId) === wantedSpan) ||
		null;
	if (exact) return exact;
	if (wantedSpan && wantedSpan === wantedTrace) {
		return pickRootSpan(spans) || spans[0] || null;
	}
	return null;
}

/** Single span by id (same shape as `getRequestViaSpanId`). */
export async function getTraceSpanRecord(
	spanId: string,
	opts?: { traceId?: string; environment?: string }
) {
	const startedAt = Date.now();
	consoleLog("[traces] span detail start", {
		spanId,
		traceId: opts?.traceId || null,
		environment: opts?.environment || null,
	});
	const { adapter, descriptor } = await resolveTracesAdapter(
		undefined,
		opts?.environment
	);
	try {
		// Grafana Explore already knows the TraceId from search metadata. Fetch
		// that trace first; a span-id-only TraceQL search is eventually
		// consistent and can intermittently return an empty result immediately
		// after the list request.
		let span: NormalizedSpan | null = null;
		if (opts?.traceId) {
			consoleLog("[traces] span detail fetching trace", {
				descriptorId: descriptor.id,
				traceId: opts.traceId,
				spanId,
			});
			const spans = await adapter.getTraceSpans(opts.traceId);
			consoleLog("[traces] span detail trace fetched", {
				descriptorId: descriptor.id,
				traceId: opts.traceId,
				requestedSpanId: spanId,
				spanCount: spans.length,
				matched: spans.some((s) => s.spanId === spanId),
			});
			span = findSpanInTrace(spans, spanId, opts.traceId);
			// SHIELD: a link can pair a span with the wrong trace (an older
			// Sessions row, a chat that spans several traces). On ClickHouse a
			// span-id lookup is exact and cheap, so find the span where it is
			// rather than answering "not found". Tempo keeps failing closed:
			// its span-id search is eventually consistent.
			if (!span && usesSqlIssueFilters(descriptor)) {
				const direct = await adapter.getSpan(spanId);
				if (direct) {
					const tree = direct.traceId
						? await adapter.getTraceSpans(direct.traceId).catch(() => [])
						: [];
					return {
						err: null,
						record: await attachLoopForDetail(
							adapter,
							descriptor,
							denormalizeSpanToTraceRow(direct),
							tree.length ? tree : [direct]
						),
					};
				}
			}
			if (!span) {
				return {
					err: getMessage().TRACE_SPAN_NOT_IN_TRACE,
					notFound: true,
					record: undefined,
				};
			}
			return {
				err: null,
				record: await attachLoopForDetail(
					adapter,
					descriptor,
					denormalizeSpanToTraceRow(span),
					spans
				),
			};
		}
		if (!opts?.traceId) span = await adapter.getSpan(spanId);
		if (!span) {
			consoleLog("[traces] span not found", {
				descriptorId: descriptor.id,
				type: descriptor.type,
				spanId,
				traceId: opts?.traceId || null,
				elapsedMs: Date.now() - startedAt,
			});
			// SHIELD: `notFound` lets the detail view say so instead of going blank.
			return { err: getMessage().TRACE_SPAN_NOT_FOUND, notFound: true, record: undefined };
		}
		consoleLog("[traces] span detail success", {
			descriptorId: descriptor.id,
			spanId,
			traceId: span.traceId,
			elapsedMs: Date.now() - startedAt,
		});
		let record = denormalizeSpanToTraceRow(span);
		if (span.traceId && typeof adapter.getTraceSpans === "function") {
			try {
				const tree = await adapter.getTraceSpans(span.traceId);
				if (tree.length) {
					record = await attachLoopForDetail(adapter, descriptor, record, tree);
				} else {
					record = await attachLoopForDetail(adapter, descriptor, record, [
						span,
					]);
				}
			} catch {
				record = await attachLoopForDetail(adapter, descriptor, record, [span]);
			}
		} else {
			record = await attachLoopForDetail(adapter, descriptor, record, [span]);
		}
		return { err: null, record };
	} catch (err) {
		rethrowIfSourceFailure(err);
		consoleLog("[traces] span detail failed", {
			descriptorId: descriptor.id,
			spanId,
			traceId: opts?.traceId || null,
			elapsedMs: Date.now() - startedAt,
			error: asErrorMessage(err),
		});
		return { err: asErrorMessage(err), record: undefined };
	}
}

/** First span for a trace id (same shape as `getRequestViaTraceId`). */
export async function getTraceRecordByTraceId(traceId: string, environment?: string) {
	const { adapter, descriptor } = await resolveTracesAdapter(undefined, environment);

	try {
		const spans = await adapter.getTraceSpans(traceId);
		const first = spans[0];
		if (!first) return { err: null, record: undefined };
		return {
			err: null,
			record: await attachLoopForDetail(
				adapter,
				descriptor,
				denormalizeSpanToTraceRow(first),
				spans
			),
		};
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { err: asErrorMessage(err), record: undefined };
	}
}

/** SHIELD: spans per hierarchy page (the old single-read cap). */
export const TRACE_HIERARCHY_PAGE_SIZE = 5000;
/** SHIELD: margin around a trace's time range when folding in its session. */
const SESSION_EXPANSION_MARGIN_MS = 60 * 60 * 1000;
/**
 * SHIELD: a whole-trace read (governance) pages through the trace up to this
 * many spans and this much wall-clock time; past either it stops and says how
 * much of the trace it covered.
 */
export const TRACE_WHOLE_READ_MAX_SPANS = 50_000;
export const TRACE_WHOLE_READ_BUDGET_MS = 45_000;

function isCodingAgentRow(row: Record<string, unknown>): boolean {
	return String(row.SpanName || "").startsWith("coding_agent.");
}

function hierarchyResult(
	rows: Record<string, unknown>[],
	page: Omit<HierarchyMeta, "missingParents" | "codingAgent">
) {
	const heirarchy = buildHierarchy(rows);
	if (!heirarchy) return { err: "Error building hierarchy", record: {} };
	const hierarchy: HierarchyMeta = {
		...page,
		missingParents: missingParentSpans(rows),
		codingAgent: rows.some(isCodingAgentRow),
	};
	return { err: null, record: heirarchy, hierarchy };
}

/**
 * SHIELD: hierarchy from an adapter that reads a trace in pages (ClickHouse).
 * The span is looked up where it is when the link paired it with the wrong
 * trace, as the span detail does.
 */
async function pagedTraceHierarchy(
	adapter: DataSourceAdapter,
	spanId: string,
	opts?: { traceId?: string; offset?: number; wholeTrace?: boolean }
) {
	const startedAt = Date.now();
	const read = (traceId: string, offset = opts?.wholeTrace ? 0 : opts?.offset) =>
		adapter.getTraceHierarchyPage!(traceId, {
			spanId,
			offset,
			limit: TRACE_HIERARCHY_PAGE_SIZE,
		});
	let traceId = opts?.traceId || "";
	let page: TraceHierarchyPage | null = traceId ? await read(traceId) : null;
	if (!page?.selectedFound) {
		const direct = await adapter.getSpan(spanId);
		if (direct?.traceId && direct.traceId !== traceId) {
			traceId = direct.traceId;
			page = await read(traceId);
		}
	}
	if (!page || page.total === 0 || page.spans.length === 0) {
		return {
			err: opts?.traceId
				? "Span not found in the selected trace and telemetry source"
				: "Span not found",
			record: {},
		};
	}

	let spans = page.spans;
	let shown = page.pageSpans;
	// SHIELD: a whole-trace read pages through every span, each page bounded
	// by the trace's own time range, until the trace, the span cap or the time
	// budget runs out.
	if (opts?.wholeTrace && page.total > page.pageSpans) {
		const byId = new Map(spans.map((span) => [span.spanId, span]));
		for (
			let offset = page.offset + page.limit;
			offset < page.total &&
			shown < TRACE_WHOLE_READ_MAX_SPANS &&
			Date.now() - startedAt < TRACE_WHOLE_READ_BUDGET_MS;
			offset += page.limit
		) {
			const next = await read(traceId, offset);
			if (!next.pageSpans) break;
			shown += next.pageSpans;
			for (const span of next.spans) byId.set(span.spanId, span);
		}
		spans = Array.from(byId.values());
	}
	// Fold in the coding session's other traces (subagents) only when the
	// whole trace fits on one page; a paged trace is shown trace-only so the
	// "N of M" count stays true.
	const anchor = spans.find((span) => span.spanId === spanId) || spans[0];
	const sessionId =
		anchor?.spanAttributes?.["coding_agent.session.id"] ||
		anchor?.resourceAttributes?.["coding_agent.session.id"];
	if (
		sessionId &&
		page.total <= page.limit &&
		adapter.capabilities?.().crossTraceSession
	) {
		try {
			const first = page.firstTimestamp ? Date.parse(page.firstTimestamp) : NaN;
			const last = page.lastTimestamp ? Date.parse(page.lastTimestamp) : NaN;
			const sessionSpans = await adapter.getSpansBySession(sessionId, {
				excludeTraceId: traceId,
				start: Number.isFinite(first) ? new Date(first - SESSION_EXPANSION_MARGIN_MS) : undefined,
				end: Number.isFinite(last) ? new Date(last + SESSION_EXPANSION_MARGIN_MS) : undefined,
				limit: Math.max(1, page.limit - page.pageSpans),
			});
			const byId = new Map<string, NormalizedSpan>();
			for (const s of [...spans, ...sessionSpans]) byId.set(s.spanId, s);
			spans = Array.from(byId.values());
		} catch {
			// Session expansion is best-effort.
		}
	}

	return hierarchyResult(spans.map(denormalizeSpanToTraceRow), {
		total: page.total,
		offset: page.offset,
		limit: page.limit,
		shown,
	});
}

/**
 * Trace hierarchy for the detail tree. External sources get a ParentSpanId
 * tree from `getTraceSpans` (and session spans when the adapter supports it).
 * Coding-agent multi-trace folding stays ClickHouse-native for now.
 */
export async function getTraceHierarchy(
	spanId: string,
	opts?: { traceId?: string; environment?: string; offset?: number; wholeTrace?: boolean }
) {
	const { adapter } = await resolveTracesAdapter(undefined, opts?.environment);

	try {
		if (typeof adapter.getTraceHierarchyPage === "function") {
			return await pagedTraceHierarchy(adapter, spanId, opts);
		}

		let span: NormalizedSpan | null = null;
		if (opts?.traceId) {
			const spans = await adapter.getTraceSpans(opts.traceId);
			span =
				spans.find((s) => s.spanId === spanId) ||
				null;
			if (!span) {
				return {
					err: "Span not found in the selected trace and telemetry source",
					record: {},
				};
			}
		}
		if (!opts?.traceId) span = await adapter.getSpan(spanId);
		if (!span) return { err: "Span not found", record: {} };

		let spans = await adapter.getTraceSpans(span.traceId);
		const sessionId =
			span.spanAttributes["coding_agent.session.id"] ||
			span.resourceAttributes["coding_agent.session.id"];
		if (sessionId && adapter.capabilities().crossTraceSession) {
			try {
				const sessionSpans = await adapter.getSpansBySession(sessionId);
				const byId = new Map<string, NormalizedSpan>();
				for (const s of [...spans, ...sessionSpans]) byId.set(s.spanId, s);
				spans = Array.from(byId.values());
			} catch {
				// Session expansion is best-effort on external sources.
			}
		}

		if (spans.length === 0) {
			return { err: "Failed to fetch trace spans", record: {} };
		}

		const rows = spans.map(denormalizeSpanToTraceRow);
		return hierarchyResult(rows, {
			total: rows.length,
			offset: 0,
			limit: rows.length,
			shown: rows.length,
		});
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { err: asErrorMessage(err), record: {} };
	}
}

const BUCKET_INTERVAL: Record<string, string> = {
	hour: "1h",
	day: "1d",
	week: "1w",
	month: "1M",
};

/** Friendly filter-bar groupBy keys -> the attribute/field an adapter groups on. */
const GROUP_BY_FIELD: Record<string, string> = {
	model: "gen_ai.request.model",
	// Prefer provider.name; ClickHouse adapter coalesces legacy gen_ai.system.
	provider: "gen_ai.provider.name",
	spanName: "SpanName",
	applicationName: "service.name",
};

function groupByToField(groupBy: string): string {
	if (groupBy in GROUP_BY_FIELD) return GROUP_BY_FIELD[groupBy];
	const sep = groupBy.indexOf(":");
	return sep === -1 ? groupBy : groupBy.slice(sep + 1);
}

/**
 * Filter-bar config (models / providers / span names / environments / maxCost).
 * Built-in ClickHouse computes it in one pass; external sources enumerate
 * distinct values per field when the adapter supports it, and return an empty
 * config (dropdowns render empty) when it does not.
 */
export async function getTraceFilterConfig(params: MetricParams) {
	const { adapter } = await resolveTracesAdapter(params.sourceId, params.environment);

	const emptyRow = {
		providers: [] as string[],
		maxCost: 0,
		models: [] as string[],
		traceTypes: [] as string[],
		totalRows: 0,
		applicationNames: [] as string[],
		spanNames: [] as string[],
		environments: [] as string[],
	};
	if (!adapter.capabilities().distinctValues) {
		// Still try planner L1 — adapters may implement via sample compute.
	}

	try {
		const query = externalTraceQuery(params, { aiSelector: false });
		// Prefer native service discovery for the Application filter (avoids
		// single-service bias from an unstratified L1 sample).
		let applicationNames: string[] = [];
		try {
			const discovered = await adapter.discoverServices(query.timeRange);
			applicationNames = discovered
				.map((d) => d.serviceName)
				.filter(Boolean);
		} catch {
			applicationNames = [];
		}

		// One shared L1 sample powers the remaining distinct probes (models,
		// providers, span names, …) instead of five separate 100-trace downloads.
		const { fetchSpansForAggregation } = await import(
			"@/lib/platform/connectors/datasource/graph/sample-fetch"
		);
		const { distinctFromSpans } = await import(
			"@/lib/platform/connectors/datasource/graph/sample-aggregate"
		);
		const { spans } = await fetchSpansForAggregation(adapter, query);
		const models = distinctFromSpans(spans, "gen_ai.request.model");
		const providers = Array.from(
			new Set([
				...distinctFromSpans(spans, "gen_ai.provider.name"),
				...distinctFromSpans(spans, "gen_ai.system"),
			])
		).filter(Boolean);
		// Prefer adapter-native enums (Jaeger /api/services/{svc}/operations) when
		// available so Span Names match the Jaeger Search UI instead of a sample.
		let spanNames: string[] = [];
		try {
			spanNames = await adapter.distinctValues("SpanName", query);
		} catch {
			spanNames = distinctFromSpans(spans, "SpanName");
		}
		if (!spanNames.length) {
			spanNames = distinctFromSpans(spans, "SpanName");
		}
		const traceTypes = distinctFromSpans(spans, "gen_ai.operation.type");
		if (!applicationNames.length) {
			applicationNames = distinctFromSpans(spans, "service.name");
		}
		return {
			err: null,
			data: [
				{
					...emptyRow,
					models,
					providers,
					spanNames,
					applicationNames,
					traceTypes,
				},
			],
		};
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { err: asErrorMessage(err), data: [emptyRow] };
	}
}

/** Attribute-key discovery for the custom-filter builder. */
export async function getTraceAttributeKeys(params: MetricParams) {
	const { adapter } = await resolveTracesAdapter(params.sourceId, params.environment);

	const empty = { err: null, spanAttributeKeys: [], resourceAttributeKeys: [] };
	try {
		const query = externalTraceQuery(params, { aiSelector: false });
		const keys = await adapter.attributeKeys("traces", query.timeRange);
		return { err: null, spanAttributeKeys: keys, resourceAttributeKeys: [] };
	} catch {
		return empty;
	}
}

/** Grouped rollup (count / cost / tokens / avg duration) for a groupBy key. */
export async function getTraceGrouped(params: MetricParams, groupBy: string) {
	const { adapter } = await resolveTracesAdapter(params.sourceId, params.environment);

	try {
		const base = externalTraceQuery(params, { aiSelector: false });
		const field = groupByToField(groupBy);
		const query: Shield360Query = {
			...base,
			groupBy: [field],
			aggregations: [
				{ fn: "count", as: "count" },
				{ fn: "sum", field: "gen_ai.usage.cost", as: "total_cost" },
				{ fn: "sum", field: "gen_ai.usage.total_tokens", as: "total_tokens" },
				{ fn: "avg", field: "duration", as: "avg_duration_seconds" },
			],
		};
		const frame = await planAndAggregateSpans(adapter, query);
		const data = (frame.rows as Record<string, unknown>[]).map((row) => ({
			group_value: String(row.group_value ?? row[field] ?? row.g0 ?? ""),
			count: Number(row.count ?? 0),
			total_cost: Number(row.total_cost ?? 0),
			total_tokens: Number(row.total_tokens ?? 0),
			avg_duration_seconds: Number(row.avg_duration_seconds ?? 0),
		}));
		return { err: null, data };
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { err: asErrorMessage(err), data: [] };
	}
}

/**
 * Signal summary bar-chart series. `signal` is "traces" or "exceptions" (the
 * latter adds an error-status filter). Built-in ClickHouse keeps its exact
 * bucketed SQL; external sources use the query planner (L0/L1/L2).
 */
export async function getTraceSummary(
	params: MetricParams,
	signal: "traces" | "exceptions" = "traces",
	/**
	 * `true` counts unique traces (the Traces tab). `false` counts spans (the
	 * Spans tab). Omitted keeps the previous external default — Tempo and
	 * Jaeger trace series — and leaves ClickHouse on span counts so the
	 * deprecated observability summary route does not change meaning.
	 */
	aggregateTraces?: boolean
) {
	const { adapter, descriptor } = await resolveTracesAdapter(params.sourceId, params.environment);

	const bucket = getSummaryBucket(params);
	const empty = { err: null, bucket, buckets: [], total: 0, peak: 0 };

	try {
		if (signal === "traces" && aggregateTraces === true && usesSqlIssueFilters(descriptor)) {
			return await getTraceSummarySeries({
				...params,
				databaseConfigId: params.databaseConfigId || descriptor.dbConfigId,
			});
		}
		const base = externalTraceQuery(params, { aiSelector: false });
		const query: Shield360Query = {
			...base,
			...(params.timezone ? { timezone: params.timezone } : {}),
			interval: BUCKET_INTERVAL[bucket] || intervalFromTimeRange(
				base.timeRange.start,
				base.timeRange.end
			),
			filters:
				signal === "exceptions"
					? [
							...(base.filters || []),
							{ target: "status", op: "in", value: ["STATUS_CODE_ERROR", "Error", "ERROR"] },
						]
					: base.filters,
			aggregations: [
				{ fn: "count", as: "count" },
				{ fn: "avg", field: "duration", as: "avgDuration" },
				{ fn: "sum", field: "gen_ai.usage.cost", as: "cost" },
				{ fn: "sum", field: "gen_ai.usage.total_tokens", as: "tokens" },
			],
		};
		// Trace backends such as Tempo can return lightweight trace summaries
		// without downloading every span. Prefer that trace-level series when
		// available so a 200-trace L1 sample is never presented as the volume.
		const frame = aggregateTraces !== false && adapter.traceTimeSeries
			? await adapter.traceTimeSeries(query)
			: await planAndSpanTimeSeries(adapter, query);
		const buckets = (frame.rows as Record<string, unknown>[]).map((row) => ({
			label: String(row.label ?? row.request_time ?? row.bucket ?? ""),
			count: Number(row.count ?? 0),
			avgDuration: Number(row.avgDuration ?? 0),
			cost: Number(row.cost ?? 0),
			tokens: Number(row.tokens ?? 0),
		}));
		const total = buckets.reduce((sum, b) => sum + b.count, 0);
		const peak = buckets.reduce((max, b) => Math.max(max, b.count), 0);
		return {
			err: null,
			bucket,
			buckets,
			total,
			peak,
			freshness: frame.meta?.freshness || "sampled",
			truncated: frame.meta?.truncated || false,
		};
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { ...empty, err: asErrorMessage(err) };
	}
}

/** The status filter the summary chart adds for exceptions, and the count below. */
const EXCEPTION_STATUS_FILTER = {
	target: "status" as const,
	op: "in" as const,
	value: ["STATUS_CODE_ERROR", "Error", "ERROR"],
};

/**
 * SHIELD: how many spans `getTraceSummary` would total, without its buckets.
 *
 * Home needs the total only. The summary chart reads Duration and two
 * SpanAttributes lookups for every span in the window, and the attribute map
 * is the widest column in otel_traces: over a long window that read alone ran
 * past Home's deadline. On a SQL source this is one `count()` over the same
 * filters (time range and status), which reads the Timestamp and StatusCode
 * columns only. Other sources keep the summary's own path (its trace-level
 * series or the planner), so the number is the one the Telemetry page shows.
 */
export async function getTraceCount(
	params: MetricParams,
	signal: "traces" | "exceptions" = "traces"
): Promise<{ err: unknown; total: number }> {
	const { adapter, descriptor } = await resolveTracesAdapter(params.sourceId, params.environment);
	let aggregatesInSource = false;
	try {
		aggregatesInSource = usesSqlIssueFilters(descriptor) && !!adapter.capabilities().serverAggregation;
	} catch {
		aggregatesInSource = false;
	}
	if (!aggregatesInSource) {
		const summary = await getTraceSummary(params, signal);
		return { err: summary.err, total: summary.total };
	}

	try {
		const base = externalTraceQuery(params, { aiSelector: false });
		const frame = await planAndAggregateSpans(adapter, {
			...base,
			filters: signal === "exceptions" ? [...(base.filters || []), EXCEPTION_STATUS_FILTER] : base.filters,
			aggregations: [{ fn: "count", as: "count" }],
		});
		const row = frame.rows[0] as Record<string, unknown> | undefined;
		return { err: null, total: Number(row?.count ?? 0) || 0 };
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { err: asErrorMessage(err), total: 0 };
	}
}

/** Total request count with previous-period comparison (dashboard graphs). */
export async function getTraceTotalRequests(params: MetricParams) {
	const { adapter } = await resolveTracesAdapter(params.sourceId, params.environment);

	try {
		const current = await planAndAggregateSpans(
			adapter,
			{
				...externalTraceQuery(params, { aiSelector: false }),
				aggregations: [{ fn: "count", as: "total_requests" }],
			},
			{}
		);
		const previousParams = getFilterPreviousParams(params);
		const previous = await planAndAggregateSpans(adapter, {
			...externalTraceQuery(previousParams, { aiSelector: false }),
			aggregations: [{ fn: "count", as: "total_requests" }],
		});
		const currentTotal = Number(
			(current.rows[0] as Record<string, unknown> | undefined)?.total_requests ??
				(current.rows[0] as Record<string, unknown> | undefined)?.count ??
				0
		);
		const previousTotal = Number(
			(previous.rows[0] as Record<string, unknown> | undefined)
				?.total_requests ??
				(previous.rows[0] as Record<string, unknown> | undefined)?.count ??
				0
		);
		return {
			err: null,
			data: [
				{
					total_requests: currentTotal,
					previous_total_requests: previousTotal,
				},
			],
		};
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { err: asErrorMessage(err), data: [] };
	}
}

/** Requests-over-time series for dashboard graphs. */
export async function getTraceRequestPerTime(params: MetricParams) {
	const { adapter } = await resolveTracesAdapter(params.sourceId, params.environment);

	try {
		const query = externalTraceQuery(params, { aiSelector: false });
		const interval =
			query.interval ||
			intervalFromTimeRange(query.timeRange.start, query.timeRange.end);
		const frame = await planAndSpanTimeSeries(
			adapter,
			{
				...query,
				// SHIELD: buckets in the reader's zone, as the summary chart's are.
				...(params.timezone ? { timezone: params.timezone } : {}),
				interval,
				aggregations: [{ fn: "count", as: "total" }],
			},
			{}
		);
		const data = (frame.rows as Record<string, unknown>[]).map((row) => ({
			total: Number(row.total ?? row.count ?? 0),
			request_time: String(row.request_time ?? row.label ?? row.bucket ?? ""),
		}));
		return { err: null, data };
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { err: asErrorMessage(err), data: [] };
	}
}

/** Average request duration with previous-period comparison. */
export async function getTraceAverageDuration(params: MetricParams) {
	const { adapter } = await resolveTracesAdapter(params.sourceId, params.environment);

	try {
		const current = await planAndAggregateSpans(adapter, {
			...externalTraceQuery(params, { aiSelector: false }),
			aggregations: [{ fn: "avg", field: "duration", as: "average_duration" }],
		});
		const previousParams = getFilterPreviousParams(params);
		const previous = await planAndAggregateSpans(adapter, {
			...externalTraceQuery(previousParams, { aiSelector: false }),
			aggregations: [{ fn: "avg", field: "duration", as: "average_duration" }],
		});
		const average_duration = Number(
			(current.rows[0] as Record<string, unknown> | undefined)
				?.average_duration ?? 0
		);
		const previous_average_duration = Number(
			(previous.rows[0] as Record<string, unknown> | undefined)
				?.average_duration ?? 0
		);
		return {
			err: null,
			data: [{ average_duration, previous_average_duration }],
		};
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { err: asErrorMessage(err), data: [] };
	}
}

/** Whether any AI traces exist in the bound traces source (onboarding gate). */
export async function getTraceExist(environment?: string) {
	const { adapter } = await resolveTracesAdapter(undefined, environment);

	try {
		const end = new Date();
		const start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
		const frame = await adapter.listSpans({
			signal: "traces",
			timeRange: { start, end },
			aiSelector: true,
			limit: 1,
		});
		return {
			err: null,
			data: [{ total_requests: frame.rows.length > 0 ? 1 : 0 }],
		};
	} catch (err) {
		rethrowIfSourceFailure(err);
		return { err: asErrorMessage(err), data: [{ total_requests: 0 }] };
	}
}

/**
 * SHIELD: where a background telemetry query (telemetry/query-jobs) runs and
 * with what filter: the same source and the same canonical parameters the
 * list resolves for these request parameters. Null for a source that is not
 * ClickHouse, which background queries do not cover.
 */
export async function traceQueryJobTarget(
	params: MetricParams
): Promise<{ databaseConfigId: string; params: MetricParams } | null> {
	const { descriptor } = await resolveTracesAdapter(params.sourceId, params.environment);
	if (!usesSqlIssueFilters(descriptor) || !descriptor.dbConfigId) return null;
	const { toMetricParams } = await import("@/lib/platform/connectors/datasource/clickhouse/query-map");
	const canonical = toMetricParams(externalTraceQuery(params, { aiSelector: false }), descriptor.dbConfigId);
	const { limit: _limit, offset: _offset, cursor: _cursor, ...rest } = canonical;
	return { databaseConfigId: descriptor.dbConfigId, params: rest as MetricParams };
}
