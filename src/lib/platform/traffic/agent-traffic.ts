/**
 * One agent's traffic over a window, reassembled.
 *
 * Wireshark's "Follow stream" takes one packet and pulls in every packet of
 * the same conversation. This takes one agent (its service and environment)
 * and a window, and pulls in every span it emitted: grouped by what each span
 * reached (see `targets.ts`) for the hub-and-spoke map, bucketed over time
 * for the scrubber under it, and listed span by span for one spoke at a time.
 *
 * Only names, counts, timings, models, tokens, cost and ids leave here —
 * never prompts, completions or any other message content.
 */

import { intelligenceDataCollector, OTEL_TRACES_TABLE_NAME } from "@/lib/platform/common";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { deploymentEnvironmentSqlPredicate } from "@/lib/platform/agents/agent-key";
import { agentsLogger } from "@/lib/platform/agents/logger";
import {
	SPAN_ERROR_SQL,
	TRAFFIC_COST_SQL,
	TRAFFIC_INPUT_TOKENS_SQL,
	TRAFFIC_OUTPUT_TOKENS_SQL,
	TRAFFIC_PROVIDER_SQL,
	TRAFFIC_TARGETS_SQL,
	trafficNodeId,
	trafficTargetPredicate,
	type TrafficTargetKind,
} from "./targets";
import { TRAFFIC_LIMITS, timelineBucketSeconds, windowSql, type TrafficEdgeInput, type TrafficWindow } from "./window";

const escape = escapeClickHouseString;

export interface TrafficScope {
	serviceName: string;
	environment?: string;
}

export interface TrafficTarget {
	id: string;
	kind: TrafficTargetKind;
	/** Empty for a folded "other" node. */
	target: string;
	provider: string;
	calls: number;
	errors: number;
	p50Ms: number;
	inputTokens: number;
	outputTokens: number;
	cost: number;
	firstSeenMs: number;
	lastSeenMs: number;
	/** Set on the node that stands for the targets folded away. */
	folded?: number;
}

export interface TrafficBucket {
	t: number;
	spans: number;
	errors: number;
}

export interface AgentTraffic {
	window: { start: string; end: string };
	bucketSeconds: number;
	totals: { spans: number; traces: number; errors: number; cost: number };
	targets: TrafficTarget[];
	timeline: TrafficBucket[];
	/** More distinct targets existed than were read. */
	truncated: boolean;
}

export interface TrafficEdgeSpan {
	traceId: string;
	spanId: string;
	spanName: string;
	timestampMs: number;
	durationMs: number;
	error: boolean;
}

export interface TrafficEdge {
	kind: TrafficTargetKind;
	target: string;
	window: { start: string; end: string };
	summary: {
		calls: number;
		errors: number;
		p50Ms: number;
		p95Ms: number;
		inputTokens: number;
		outputTokens: number;
		cost: number;
	};
	spanNames: Array<{ name: string; calls: number }>;
	recent: TrafficEdgeSpan[];
}

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};

export function trafficScopeSql(scope: TrafficScope, window: TrafficWindow): string {
	return [
		`ServiceName = '${escape(scope.serviceName)}'`,
		deploymentEnvironmentSqlPredicate(scope.environment, escape),
		windowSql(window),
	].join("\n\t\t\tAND ");
}

/**
 * The columns every target aggregate shares. Tokens, cost and provider belong
 * to the model a span called, so they only land on model spokes; a tool the
 * same span picked must not claim the same spend again.
 */
export function targetAggregateSql(kindExpr: string): string {
	return `
			anyIf(${TRAFFIC_PROVIDER_SQL}, ${kindExpr} = 'model' AND ${TRAFFIC_PROVIDER_SQL} != '') AS provider,
			toUInt64(count()) AS calls,
			toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors,
			quantile(0.5)(toFloat64(Duration) / 1e6) AS p50_ms,
			sumIf(${TRAFFIC_INPUT_TOKENS_SQL}, ${kindExpr} = 'model') AS input_tokens,
			sumIf(${TRAFFIC_OUTPUT_TOKENS_SQL}, ${kindExpr} = 'model') AS output_tokens,
			sumIf(${TRAFFIC_COST_SQL}, ${kindExpr} = 'model') AS cost,
			toUnixTimestamp64Milli(min(Timestamp)) AS first_ms,
			toUnixTimestamp64Milli(max(Timestamp)) AS last_ms`;
}

export function buildTargetsQuery(scope: TrafficScope, window: TrafficWindow): string {
	return `
		SELECT
			t.1 AS kind,
			t.2 AS target,${targetAggregateSql("t.1")}
		FROM ${OTEL_TRACES_TABLE_NAME}
		ARRAY JOIN ${TRAFFIC_TARGETS_SQL} AS t
		WHERE ${trafficScopeSql(scope, window)}
		GROUP BY kind, target
		ORDER BY calls DESC
		LIMIT ${TRAFFIC_LIMITS.maxTargetRows + 1}
	`;
}

export function buildTimelineQuery(scope: TrafficScope, window: TrafficWindow, bucketSeconds: number): string {
	return `
		SELECT
			toUnixTimestamp(toStartOfInterval(toDateTime(Timestamp), INTERVAL ${Math.max(1, Math.floor(bucketSeconds))} SECOND)) * 1000 AS t,
			toUInt64(count()) AS spans,
			toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${trafficScopeSql(scope, window)}
		GROUP BY t
		ORDER BY t
	`;
}

export function buildTotalsQuery(scope: TrafficScope, window: TrafficWindow): string {
	return `
		SELECT
			toUInt64(count()) AS spans,
			toUInt64(uniq(TraceId)) AS traces,
			toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors,
			sum(${TRAFFIC_COST_SQL}) AS cost
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${trafficScopeSql(scope, window)}
	`;
}

export type TargetRow = {
	kind: TrafficTargetKind;
	target: string;
	provider?: string;
	calls: number | string;
	errors: number | string;
	p50_ms: number | string;
	input_tokens: number | string;
	output_tokens: number | string;
	cost: number | string;
	first_ms: number | string;
	last_ms: number | string;
};

export function targetFromRow(row: TargetRow): TrafficTarget {
	return {
		id: trafficNodeId(row.kind, row.target),
		kind: row.kind,
		target: row.target,
		provider: row.provider || "",
		calls: num(row.calls),
		errors: num(row.errors),
		p50Ms: num(row.p50_ms),
		inputTokens: num(row.input_tokens),
		outputTokens: num(row.output_tokens),
		cost: num(row.cost),
		firstSeenMs: num(row.first_ms),
		lastSeenMs: num(row.last_ms),
	};
}

/**
 * Keep the busiest targets of each kind and fold the rest into one "other"
 * node per kind, so a chatty agent still draws as a readable hub.
 */
export function foldTargets(targets: TrafficTarget[], perKind: number = TRAFFIC_LIMITS.targetsPerKind): TrafficTarget[] {
	const byKind = new Map<TrafficTargetKind, TrafficTarget[]>();
	for (const target of targets) {
		const list = byKind.get(target.kind) ?? [];
		list.push(target);
		byKind.set(target.kind, list);
	}
	const out: TrafficTarget[] = [];
	for (const [kind, list] of Array.from(byKind.entries())) {
		list.sort((a, b) => b.calls - a.calls || a.target.localeCompare(b.target));
		if (list.length <= perKind) {
			out.push(...list);
			continue;
		}
		const keep = list.slice(0, Math.max(1, perKind - 1));
		const rest = list.slice(keep.length);
		out.push(...keep, {
			id: trafficNodeId(kind, "__other__"),
			kind,
			target: "",
			provider: "",
			calls: rest.reduce((s, t) => s + t.calls, 0),
			errors: rest.reduce((s, t) => s + t.errors, 0),
			p50Ms: 0,
			inputTokens: rest.reduce((s, t) => s + t.inputTokens, 0),
			outputTokens: rest.reduce((s, t) => s + t.outputTokens, 0),
			cost: rest.reduce((s, t) => s + t.cost, 0),
			firstSeenMs: Math.min(...rest.map((t) => t.firstSeenMs)),
			lastSeenMs: Math.max(...rest.map((t) => t.lastSeenMs)),
			folded: rest.length,
		});
	}
	return out;
}

/** Fill empty buckets so the scrubber's bars sit on a continuous axis. */
export function fillTimeline(rows: TrafficBucket[], window: TrafficWindow, bucketSeconds: number): TrafficBucket[] {
	const step = bucketSeconds * 1000;
	const first = Math.floor(window.start.getTime() / step) * step;
	const byT = new Map(rows.map((r) => [r.t, r]));
	const out: TrafficBucket[] = [];
	for (let t = first; t <= window.end.getTime(); t += step) {
		out.push(byT.get(t) ?? { t, spans: 0, errors: 0 });
	}
	return out;
}

async function read<T>(query: string, dbConfigId: string | undefined, label: string): Promise<T[]> {
	const res = await intelligenceDataCollector({ query }, "query", dbConfigId);
	if (res.err) {
		agentsLogger.error(label, { err: res.err });
		throw new Error(String(res.err));
	}
	return (res.data as T[]) || [];
}

export async function getAgentTraffic(
	scope: TrafficScope,
	window: TrafficWindow,
	dbConfigId?: string
): Promise<AgentTraffic> {
	const bucketSeconds = timelineBucketSeconds(window);
	const [targetRows, timelineRows, totalsRows] = await Promise.all([
		read<TargetRow>(buildTargetsQuery(scope, window), dbConfigId, "traffic_targets_failed"),
		read<{ t: number | string; spans: number | string; errors: number | string }>(
			buildTimelineQuery(scope, window, bucketSeconds),
			dbConfigId,
			"traffic_timeline_failed"
		),
		read<{ spans: number | string; traces: number | string; errors: number | string; cost: number | string }>(
			buildTotalsQuery(scope, window),
			dbConfigId,
			"traffic_totals_failed"
		),
	]);
	const truncated = targetRows.length > TRAFFIC_LIMITS.maxTargetRows;
	const totals = totalsRows[0];
	return {
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		bucketSeconds,
		totals: {
			spans: num(totals?.spans),
			traces: num(totals?.traces),
			errors: num(totals?.errors),
			cost: num(totals?.cost),
		},
		targets: foldTargets(targetRows.slice(0, TRAFFIC_LIMITS.maxTargetRows).map(targetFromRow)),
		timeline: fillTimeline(
			timelineRows.map((r) => ({ t: num(r.t), spans: num(r.spans), errors: num(r.errors) })),
			window,
			bucketSeconds
		),
		truncated,
	};
}

export function buildEdgeWhere(input: TrafficEdgeInput, scope: TrafficScope): string {
	return `${trafficScopeSql(scope, input)}\n\t\t\tAND ${trafficTargetPredicate(input.kind, input.target, escape)}`;
}

export async function getTrafficEdge(
	input: TrafficEdgeInput,
	scope: TrafficScope,
	dbConfigId?: string
): Promise<TrafficEdge> {
	const where = buildEdgeWhere(input, scope);
	const spendOnly = input.kind === "model";
	const [summaryRows, nameRows, recentRows] = await Promise.all([
		read<Record<string, number | string>>(
			`
		SELECT
			toUInt64(count()) AS calls,
			toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors,
			quantile(0.5)(toFloat64(Duration) / 1e6) AS p50_ms,
			quantile(0.95)(toFloat64(Duration) / 1e6) AS p95_ms,
			${spendOnly ? `sum(${TRAFFIC_INPUT_TOKENS_SQL})` : "toFloat64(0)"} AS input_tokens,
			${spendOnly ? `sum(${TRAFFIC_OUTPUT_TOKENS_SQL})` : "toFloat64(0)"} AS output_tokens,
			${spendOnly ? `sum(${TRAFFIC_COST_SQL})` : "toFloat64(0)"} AS cost
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
	`,
			dbConfigId,
			"traffic_edge_summary_failed"
		),
		read<{ name: string; calls: number | string }>(
			`
		SELECT SpanName AS name, toUInt64(count()) AS calls
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
		GROUP BY name
		ORDER BY calls DESC
		LIMIT 5
	`,
			dbConfigId,
			"traffic_edge_names_failed"
		),
		read<Record<string, number | string>>(
			`
		SELECT
			TraceId AS trace_id,
			SpanId AS span_id,
			SpanName AS span_name,
			toUnixTimestamp64Milli(Timestamp) AS ts_ms,
			toFloat64(Duration) / 1e6 AS duration_ms,
			${SPAN_ERROR_SQL} AS is_error
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
		ORDER BY Timestamp DESC
		LIMIT ${TRAFFIC_LIMITS.edgeSpans}
	`,
			dbConfigId,
			"traffic_edge_recent_failed"
		),
	]);
	const s = summaryRows[0] ?? {};
	return {
		kind: input.kind,
		target: input.target,
		window: { start: input.start.toISOString(), end: input.end.toISOString() },
		summary: {
			calls: num(s.calls),
			errors: num(s.errors),
			p50Ms: num(s.p50_ms),
			p95Ms: num(s.p95_ms),
			inputTokens: num(s.input_tokens),
			outputTokens: num(s.output_tokens),
			cost: num(s.cost),
		},
		spanNames: nameRows.map((r) => ({ name: String(r.name), calls: num(r.calls) })),
		recent: recentRows.map((r) => ({
			traceId: String(r.trace_id),
			spanId: String(r.span_id),
			spanName: String(r.span_name),
			timestampMs: num(r.ts_ms),
			durationMs: num(r.duration_ms),
			error: num(r.is_error) === 1,
		})),
	};
}

export interface TrafficReplayEvent {
	t: number;
	kind: TrafficTargetKind;
	target: string;
	error: boolean;
}

export interface TrafficReplay {
	window: { start: string; end: string };
	events: TrafficReplayEvent[];
	/** The window held more calls than a replay carries; the latest are kept. */
	truncated: boolean;
}

export function buildReplayQuery(scope: TrafficScope, window: TrafficWindow, limit: number = TRAFFIC_LIMITS.replayEvents): string {
	return `
		SELECT * FROM (
			SELECT
				toUnixTimestamp64Milli(Timestamp) AS t,
				t_.1 AS kind,
				t_.2 AS target,
				${SPAN_ERROR_SQL} AS is_error
			FROM ${OTEL_TRACES_TABLE_NAME}
			ARRAY JOIN ${TRAFFIC_TARGETS_SQL} AS t_
			WHERE ${trafficScopeSql(scope, window)}
			ORDER BY Timestamp DESC
			LIMIT ${limit + 1}
		)
		ORDER BY t ASC
	`;
}

/** Every call the agent made in a window, in order, for playing the map back. */
export async function getAgentTrafficReplay(
	scope: TrafficScope,
	window: TrafficWindow,
	dbConfigId?: string
): Promise<TrafficReplay> {
	const rows = await read<{ t: number | string; kind: TrafficTargetKind; target: string; is_error: number | string }>(
		buildReplayQuery(scope, window),
		dbConfigId,
		"traffic_replay_failed"
	);
	const truncated = rows.length > TRAFFIC_LIMITS.replayEvents;
	const kept = truncated ? rows.slice(rows.length - TRAFFIC_LIMITS.replayEvents) : rows;
	return {
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		events: kept.map((r) => ({ t: num(r.t), kind: r.kind, target: r.target, error: num(r.is_error) === 1 })),
		truncated,
	};
}
