/**
 * One node of the aggregate call graph, opened.
 *
 * The call graph (`aggregate-graph.ts`) summarises a sample of traces into
 * nodes keyed by span name, plus synthetic `tool` nodes derived from
 * `gen_ai.tool.name`. This module answers "what is behind that node?" over
 * the page's time window and the agent's scope: call counts, latency
 * percentiles, error rate, the models and spend on LLM spans, and a handful
 * of recent spans to open in the trace detail view.
 *
 * Only names, counts, timings, models, tokens, cost and ids leave here —
 * never prompts, completions or any other message content.
 */

import {
	intelligenceDataCollector,
	OTEL_TRACES_TABLE_NAME,
} from "@/lib/platform/common";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { buildVersionWhereClause } from "./version-where";
import { deploymentEnvironmentSqlPredicate } from "./agent-key";
import { agentsLogger } from "./logger";
import type { VersionFilter } from "@/types/platform";
import getMessage from "@/constants/messages";

const escape = escapeClickHouseString;

export type NodeDetailKind = "span" | "tool";

/** Hard caps: every list the panel shows is bounded server-side. */
export const NODE_DETAIL_LIMITS = {
	examples: 10,
	slowest: 5,
	models: 20,
	maxNameLength: 512,
	/** Widest window a caller may ask for (the 3M preset is 90 days). */
	maxWindowMs: 92 * 24 * 60 * 60 * 1000,
	defaultWindowMs: 24 * 60 * 60 * 1000,
} as const;

const HEALTHY_STATUS_VALUES = [
	"STATUS_CODE_OK",
	"STATUS_CODE_UNSET",
	"Ok",
	"Unset",
];

const AGENT_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const VERSION_HASH_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

export interface NodeDetailInput {
	name: string;
	kind: NodeDetailKind;
	start: Date;
	end: Date;
	versionHash?: string;
}

export interface NodeDetailScope {
	serviceName: string;
	environment?: string;
	versionFilter?: VersionFilter | null;
}

export interface NodeDetailSpan {
	traceId: string;
	spanId: string;
	timestampMs: number;
	durationMs: number;
	statusCode: string;
	error: boolean;
}

export interface NodeDetailModel {
	model: string;
	calls: number;
	inputTokens: number;
	outputTokens: number;
	cost: number;
}

export interface NodeDetail {
	name: string;
	kind: NodeDetailKind;
	window: { start: string; end: string };
	summary: {
		calls: number;
		errors: number;
		errorRate: number;
		p50Ms: number;
		p95Ms: number;
		llmCalls: number;
	};
	models: NodeDetailModel[];
	examples: NodeDetailSpan[];
	/** Slowest calls in the window — tool nodes only, empty otherwise. */
	slowest: NodeDetailSpan[];
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function isValidAgentKey(value: unknown): value is string {
	return typeof value === "string" && AGENT_KEY_PATTERN.test(value);
}

/**
 * Validate the query string of `GET /api/agents/[agentKey]/graph/node`.
 * Anything malformed is refused with a message rather than coerced, so a
 * bad link fails loudly instead of quietly querying the wrong thing.
 */
export function parseNodeDetailInput(
	params: URLSearchParams,
	now: Date = new Date()
): ParseResult<NodeDetailInput> {
	const m = getMessage();
	const rawName = params.get("name");
	const name = rawName?.trim() ?? "";
	if (
		!name ||
		name.length > NODE_DETAIL_LIMITS.maxNameLength ||
		CONTROL_CHARS.test(name)
	) {
		return { ok: false, error: m.AGENTS_NODE_ERROR_INVALID_NAME };
	}

	const rawKind = params.get("kind");
	if (rawKind !== null && rawKind !== "span" && rawKind !== "tool") {
		return { ok: false, error: m.AGENTS_NODE_ERROR_INVALID_KIND };
	}
	const kind: NodeDetailKind = rawKind === "tool" ? "tool" : "span";

	const rawStart = params.get("start");
	const rawEnd = params.get("end");
	let start: Date;
	let end: Date;
	if (rawStart === null && rawEnd === null) {
		end = now;
		start = new Date(now.getTime() - NODE_DETAIL_LIMITS.defaultWindowMs);
	} else {
		if (!rawStart || !rawEnd) {
			return { ok: false, error: m.AGENTS_NODE_ERROR_INVALID_WINDOW };
		}
		start = new Date(rawStart);
		end = new Date(rawEnd);
		if (
			Number.isNaN(start.getTime()) ||
			Number.isNaN(end.getTime()) ||
			start.getTime() >= end.getTime()
		) {
			return { ok: false, error: m.AGENTS_NODE_ERROR_INVALID_WINDOW };
		}
		if (end.getTime() - start.getTime() > NODE_DETAIL_LIMITS.maxWindowMs) {
			return { ok: false, error: m.AGENTS_NODE_ERROR_WINDOW_TOO_WIDE };
		}
	}

	const rawVersion = params.get("versionHash");
	let versionHash: string | undefined;
	if (rawVersion !== null && rawVersion !== "") {
		if (!VERSION_HASH_PATTERN.test(rawVersion)) {
			return { ok: false, error: m.AGENTS_NODE_ERROR_INVALID_VERSION };
		}
		versionHash = rawVersion;
	}

	return { ok: true, value: { name, kind, start, end, versionHash } };
}

/** The spans a node stands for: a span name, or a tool named on a span. */
function nodePredicate(input: Pick<NodeDetailInput, "name" | "kind">): string {
	const value = escape(input.name);
	if (input.kind === "tool") {
		// Same derivation as the graph's tool nodes: the tool name recorded on
		// a span, possibly as a comma-separated list.
		return `has(arrayMap(s -> trimBoth(s), splitByString(',', SpanAttributes['gen_ai.tool.name'])), '${value}')`;
	}
	return `SpanName = '${value}'`;
}

export function buildNodeDetailWhere(
	input: Pick<NodeDetailInput, "name" | "kind" | "start" | "end">,
	scope: NodeDetailScope
): string {
	const clauses = [
		`ServiceName = '${escape(scope.serviceName)}'`,
		deploymentEnvironmentSqlPredicate(scope.environment, escape),
	];
	const versionClause = buildVersionWhereClause(scope.versionFilter);
	if (versionClause) clauses.push(versionClause);
	// toISOString() output is fixed-format, so it cannot break the literal.
	clauses.push(
		`Timestamp >= parseDateTimeBestEffort('${input.start.toISOString()}')`,
		`Timestamp <= parseDateTimeBestEffort('${input.end.toISOString()}')`,
		nodePredicate(input)
	);
	return clauses.join("\n\t\t\tAND ");
}

export interface NodeDetailQueries {
	summary: string;
	models: string;
	examples: string;
	slowest?: string;
}

export function buildNodeDetailQueries(
	input: Pick<NodeDetailInput, "name" | "kind" | "start" | "end">,
	scope: NodeDetailScope
): NodeDetailQueries {
	const where = buildNodeDetailWhere(input, scope);
	const healthy = HEALTHY_STATUS_VALUES.map((s) => `'${s}'`).join(", ");
	const spanColumns = `
			TraceId AS trace_id,
			SpanId AS span_id,
			toUnixTimestamp64Milli(Timestamp) AS timestamp_ms,
			toFloat64(Duration) / 1e6 AS duration_ms,
			StatusCode AS status_code`;

	const summary = `
		SELECT
			toUInt64(count()) AS calls,
			toUInt64(countIf(StatusCode NOT IN (${healthy}))) AS errors,
			if(count() = 0, 0, quantile(0.5)(toFloat64(Duration) / 1e6)) AS p50_ms,
			if(count() = 0, 0, quantile(0.95)(toFloat64(Duration) / 1e6)) AS p95_ms,
			toUInt64(countIf(SpanAttributes['gen_ai.request.model'] != '')) AS llm_calls
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
	`;

	const models = `
		SELECT
			SpanAttributes['gen_ai.request.model'] AS model,
			toUInt64(count()) AS calls,
			sum(toFloat64OrZero(if(SpanAttributes['gen_ai.usage.input_tokens'] != '', SpanAttributes['gen_ai.usage.input_tokens'], SpanAttributes['gen_ai.usage.prompt_tokens']))) AS input_tokens,
			sum(toFloat64OrZero(if(SpanAttributes['gen_ai.usage.output_tokens'] != '', SpanAttributes['gen_ai.usage.output_tokens'], SpanAttributes['gen_ai.usage.completion_tokens']))) AS output_tokens,
			sum(toFloat64OrZero(SpanAttributes['gen_ai.usage.cost'])) AS cost
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
			AND SpanAttributes['gen_ai.request.model'] != ''
		GROUP BY model
		ORDER BY calls DESC
		LIMIT ${NODE_DETAIL_LIMITS.models}
	`;

	const examples = `
		SELECT ${spanColumns}
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
		ORDER BY Timestamp DESC
		LIMIT ${NODE_DETAIL_LIMITS.examples}
	`;

	const queries: NodeDetailQueries = { summary, models, examples };
	if (input.kind === "tool") {
		queries.slowest = `
		SELECT ${spanColumns}
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
		ORDER BY Duration DESC
		LIMIT ${NODE_DETAIL_LIMITS.slowest}
	`;
	}
	return queries;
}

function num(value: unknown): number {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
}

const HEALTHY = new Set(HEALTHY_STATUS_VALUES);

function toSpan(row: Record<string, unknown>): NodeDetailSpan {
	const statusCode = String(row.status_code ?? "");
	return {
		traceId: String(row.trace_id ?? ""),
		spanId: String(row.span_id ?? ""),
		timestampMs: num(row.timestamp_ms),
		durationMs: num(row.duration_ms),
		statusCode,
		error: statusCode !== "" && !HEALTHY.has(statusCode),
	};
}

export class NodeDetailQueryError extends Error {}

type Rows = Array<Record<string, unknown>>;

async function run(query: string, dbConfigId?: string): Promise<Rows> {
	const res = await intelligenceDataCollector({ query }, "query", dbConfigId);
	if (res.err) {
		agentsLogger.error("node_detail_query_failed", { err: res.err });
		throw new NodeDetailQueryError(String(res.err));
	}
	return ((res.data as Rows) || []).slice(0, 100);
}

export async function getNodeDetail(
	input: NodeDetailInput,
	scope: NodeDetailScope,
	dbConfigId?: string
): Promise<NodeDetail> {
	const queries = buildNodeDetailQueries(input, scope);
	const [summaryRows, modelRows, exampleRows, slowestRows] = await Promise.all([
		run(queries.summary, dbConfigId),
		run(queries.models, dbConfigId),
		run(queries.examples, dbConfigId),
		queries.slowest ? run(queries.slowest, dbConfigId) : Promise.resolve([]),
	]);

	const s = summaryRows[0] || {};
	const calls = num(s.calls);
	const errors = num(s.errors);
	return {
		name: input.name,
		kind: input.kind,
		window: { start: input.start.toISOString(), end: input.end.toISOString() },
		summary: {
			calls,
			errors,
			errorRate: calls > 0 ? errors / calls : 0,
			p50Ms: num(s.p50_ms),
			p95Ms: num(s.p95_ms),
			llmCalls: num(s.llm_calls),
		},
		models: modelRows.slice(0, NODE_DETAIL_LIMITS.models).map((row) => ({
			model: String(row.model ?? ""),
			calls: num(row.calls),
			inputTokens: num(row.input_tokens),
			outputTokens: num(row.output_tokens),
			cost: num(row.cost),
		})),
		examples: exampleRows.slice(0, NODE_DETAIL_LIMITS.examples).map(toSpan),
		slowest: slowestRows.slice(0, NODE_DETAIL_LIMITS.slowest).map(toSpan),
	};
}
