import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";

// The SQL behind "Cost of code": what instrumented application code spends on
// model calls, by the code that made them.
//
// Every statement here is fixed text. The only values that vary per request
// (the window, its midpoint, an optional service) are ClickHouse query
// parameters, bound by the client, never pasted in: `{start:String}`,
// `{end:String}`, `{mid:String}`, `{service:String}`. The table name is the
// one place text is interpolated, and it comes from the tenant's own database
// config (traceReadScope), never from the request; `assertTableRef` refuses
// anything that is not a plain `db.table` reference all the same.
//
// The tenant boundary is the database: every query runs on the caller's own
// data source, so no tenant predicate is needed (see traces/clickhouse-read).

export type CostOfCodeParams = {
	start: string;
	end: string;
	mid: string;
	service: string;
};

const TABLE_REF = /^(?:`?[A-Za-z0-9_]+`?\.)?`?[A-Za-z0-9_]+`?$/;

/** A traces table reference we produced ourselves: `db.otel_traces`, nothing else. */
export function assertTableRef(table: string): string {
	if (!TABLE_REF.test(table)) throw new Error("Refusing an unexpected traces table reference.");
	return table;
}

// Attribute expressions. OTel GenAI names first, the older ones the
// enrichment step maps from as a fallback for rows written before it ran.
const attr = (key: string) => `SpanAttributes['${key}']`;
const firstOf = (...keys: string[]) =>
	keys.length === 1 ? attr(keys[0]) : `multiIf(${keys.slice(0, -1).map((k) => `notEmpty(${attr(k)}), ${attr(k)}`).join(", ")}, ${attr(keys[keys.length - 1])})`;

/**
 * True when a span carries a model attribute. Same rows as notEmpty(MODEL_EXPR)
 * requires, but written so ClickHouse can use the bloom-filter index on
 * mapKeys(SpanAttributes) (idx_span_attr_key) and skip every granule without a
 * model call: on a tenant with 223 M spans in 30 days and 46 k model spans it
 * reads 121 of 27,778 granules, 0.5 s instead of 18.6 s. Always pair it with
 * notEmpty(MODEL_EXPR); it narrows, it does not replace.
 */
export const HAS_MODEL_KEY_EXPR = `(mapContains(SpanAttributes, 'gen_ai.request.model') OR mapContains(SpanAttributes, 'gen_ai.response.model'))`;
export const COST_EXPR = `toFloat64OrZero(${attr("gen_ai.usage.cost")})`;
export const MODEL_EXPR = firstOf("gen_ai.request.model", "gen_ai.response.model");
export const PROVIDER_EXPR = firstOf("gen_ai.provider.name", "gen_ai.system");
export const INPUT_EXPR = `toUInt64OrZero(${firstOf("gen_ai.usage.input_tokens", "gen_ai.usage.prompt_tokens")})`;
export const OUTPUT_EXPR = `toUInt64OrZero(${firstOf("gen_ai.usage.output_tokens", "gen_ai.usage.completion_tokens")})`;
export const CACHE_READ_EXPR = `toUInt64OrZero(${firstOf(
	"gen_ai.usage.cache_read.input_tokens",
	"gen_ai.usage.prompt_tokens_details.cache_read"
)})`;
/** Where in the code the call was made, when the instrumentation says (OTel `code.*`, old and new names). */
export const CODE_FUNCTION_EXPR = `multiIf(notEmpty(${attr("code.function.name")}), ${attr("code.function.name")}, notEmpty(${attr(
	"code.function"
)}), concat(if(notEmpty(${attr("code.namespace")}), concat(${attr("code.namespace")}, '.'), ''), ${attr("code.function")}), '')`;
export const CODE_FILE_EXPR = firstOf("code.file.path", "code.filepath");
/** The build that made the call: service.version, else a VCS revision. */
export const VERSION_EXPR = `multiIf(notEmpty(ResourceAttributes['service.version']), ResourceAttributes['service.version'], notEmpty(ResourceAttributes['vcs.ref.head.revision']), ResourceAttributes['vcs.ref.head.revision'], ${attr(
	"vcs.ref.head.revision"
)})`;
const resourceOrSpan = (key: string) =>
	`if(notEmpty(ResourceAttributes['${key}']), ResourceAttributes['${key}'], ${attr(key)})`;
/** The commit the running build was made from (OTel vcs.ref.head.revision). */
export const REVISION_EXPR = `lower(${resourceOrSpan("vcs.ref.head.revision")})`;
/** The repository it came from (OTel vcs.repository.url.full), as the SDK or ingest normalised it. */
export const REPOSITORY_EXPR = resourceOrSpan("vcs.repository.url.full");
export const REF_NAME_EXPR = resourceOrSpan("vcs.ref.head.name");
export const CODE_LINE_EXPR = `toUInt32OrZero(${firstOf("code.line.number", "code.lineno")})`;
/** Prompt content, when the tenant chose to keep it; empty (and so ignored) otherwise. */
export const CONTENT_HASH_EXPR = `if(notEmpty(${attr("gen_ai.input.messages")}), cityHash64(${attr("gen_ai.input.messages")}), 0)`;
export const IS_ERROR_EXPR = "StatusCode IN ('Error', 'STATUS_CODE_ERROR')";
export const TOOL_CALL_EXPR = `positionCaseInsensitive(${attr("gen_ai.response.finish_reasons")}, 'tool') > 0`;

const HTTP_METHOD = `if(notEmpty(${attr("http.request.method")}), ${attr("http.request.method")}, ${attr("http.method")})`;
/** A root span's name for the request it served: method and route when it has them, its span name otherwise. */
export const ENTRY_EXPR = `multiIf(notEmpty(${attr("http.route")}), trimBoth(concat(${HTTP_METHOD}, ' ', ${attr(
	"http.route"
)})), notEmpty(${attr("url.template")}), trimBoth(concat(${HTTP_METHOD}, ' ', ${attr("url.template")})), SpanName)`;
export const ENTRY_HAS_ROUTE_EXPR = `notEmpty(${attr("http.route")}) OR notEmpty(${attr("url.template")})`;

const WINDOW = "Timestamp >= parseDateTime64BestEffort({start:String}, 9) AND Timestamp < parseDateTime64BestEffort({end:String}, 9)";
const SERVICE = "({service:String} = '' OR ServiceName = {service:String})";

/**
 * Model calls made by application code: a model on the span, not a vector
 * store, not an embedding, and not the coding-agent hook telemetry (that is
 * developers' tooling, reported on its own page).
 */
export const LLM_SPAN_WHERE = [
	WINDOW,
	SERVICE,
	HAS_MODEL_KEY_EXPR,
	`notEmpty(${MODEL_EXPR})`,
	`${attr("gen_ai.operation.name")} NOT IN ('vectordb', 'embeddings', 'embedding', 'retrieval')`,
	EXCLUDE_CODING_AGENT_WHERE,
].join(" AND ");

function llmCte(table: string): string {
	return `llm AS (
		SELECT
			TraceId, SpanId, ParentSpanId, Timestamp, ServiceName, SpanName,
			${MODEL_EXPR} AS model,
			lower(${PROVIDER_EXPR}) AS provider,
			${COST_EXPR} AS cost,
			${INPUT_EXPR} AS input_tokens,
			${OUTPUT_EXPR} AS output_tokens,
			${CACHE_READ_EXPR} AS cache_read_tokens,
			${CODE_FUNCTION_EXPR} AS code_function,
			${CODE_FILE_EXPR} AS code_file,
			${VERSION_EXPR} AS version,
			${REVISION_EXPR} AS revision,
			${REPOSITORY_EXPR} AS repository,
			${REF_NAME_EXPR} AS ref_name,
			${CODE_LINE_EXPR} AS code_line,
			${CONTENT_HASH_EXPR} AS content_hash,
			${IS_ERROR_EXPR} AS is_error,
			${TOOL_CALL_EXPR} AS is_tool_call
		FROM ${assertTableRef(table)}
		WHERE ${LLM_SPAN_WHERE}
	)`;
}

/**
 * One row per code path: service, the request that led to the call (the
 * trace's root span), the operation (the model span's name), the code
 * location if instrumented, and the model. Carries what the detectors need:
 * token percentiles, the two halves of the window, cache use, and the most
 * expensive call as an example.
 *
 * The root span is looked up within the window widened by an hour on the
 * left, so a long request that started just before the window still names
 * its entry point.
 */
export function codePathsSql(table: string, limit = 1000): string {
	const t = assertTableRef(table);
	const rows = Math.max(1, Math.min(5000, Math.floor(limit)));
	return `WITH ${llmCte(t)},
	roots AS (
		SELECT
			TraceId,
			argMin(${ENTRY_EXPR}, Timestamp) AS root_entry,
			argMin(${ENTRY_HAS_ROUTE_EXPR}, Timestamp) AS root_has_route
		FROM ${t}
		WHERE Timestamp >= parseDateTime64BestEffort({start:String}, 9) - INTERVAL 1 HOUR
			AND Timestamp < parseDateTime64BestEffort({end:String}, 9)
			AND ParentSpanId = ''
			AND TraceId IN (SELECT DISTINCT TraceId FROM llm)
		GROUP BY TraceId
	)
	SELECT
		llm.ServiceName AS service,
		multiIf(llm.ParentSpanId = '', '', roots.TraceId = '', '', roots.root_entry) AS entry,
		multiIf(llm.ParentSpanId = '', 'self', roots.TraceId = '', 'unknown', roots.root_has_route, 'route', 'span') AS entry_kind,
		llm.SpanName AS operation,
		llm.code_function AS code_function,
		llm.code_file AS code_file,
		llm.model AS model,
		any(llm.provider) AS provider,
		count() AS calls,
		uniqExact(llm.TraceId) AS traces,
		countIf(llm.is_error) AS errors,
		countIf(llm.is_tool_call) AS tool_calls,
		sum(llm.cost) AS cost,
		sum(llm.input_tokens) AS input_tokens,
		sum(llm.output_tokens) AS output_tokens,
		sum(llm.cache_read_tokens) AS cache_read_tokens,
		countIf(llm.cache_read_tokens > 0) AS cached_calls,
		quantile(0.05)(llm.input_tokens) AS input_p05,
		quantile(0.5)(llm.input_tokens) AS input_p50,
		quantile(0.9)(llm.output_tokens) AS output_p90,
		countIf(llm.Timestamp < parseDateTime64BestEffort({mid:String}, 9)) AS calls_first,
		countIf(llm.Timestamp >= parseDateTime64BestEffort({mid:String}, 9)) AS calls_second,
		avgIf(llm.input_tokens, llm.Timestamp < parseDateTime64BestEffort({mid:String}, 9)) AS input_avg_first,
		avgIf(llm.input_tokens, llm.Timestamp >= parseDateTime64BestEffort({mid:String}, 9)) AS input_avg_second,
		avgIf(llm.output_tokens, llm.Timestamp < parseDateTime64BestEffort({mid:String}, 9)) AS output_avg_first,
		avgIf(llm.output_tokens, llm.Timestamp >= parseDateTime64BestEffort({mid:String}, 9)) AS output_avg_second,
		sumIf(llm.cost, notEmpty(llm.version)) AS cost_with_version,
		uniqExactIf(llm.version, notEmpty(llm.version)) AS versions,
		anyIf(llm.repository, notEmpty(llm.repository)) AS repository,
		argMaxIf(llm.revision, llm.Timestamp, notEmpty(llm.revision)) AS revision,
		argMaxIf(llm.code_line, llm.cost, llm.code_line > 0) AS code_line,
		argMax(llm.TraceId, llm.cost) AS example_trace_id,
		argMax(llm.SpanId, llm.cost) AS example_span_id
	FROM llm
	LEFT JOIN roots ON roots.TraceId = llm.TraceId
	GROUP BY service, entry, entry_kind, operation, code_function, code_file, model
	ORDER BY cost DESC, calls DESC
	LIMIT ${rows}`;
}

/** Window totals, so the page states the whole spend and not only the rows it lists. */
export function totalsSql(table: string): string {
	return `WITH ${llmCte(table)}
	SELECT
		count() AS total_calls,
		sum(cost) AS total_cost,
		countIf(cost > 0) AS priced_calls,
		sumIf(cost, notEmpty(code_function) OR notEmpty(code_file)) AS cost_with_code,
		sumIf(cost, notEmpty(version)) AS cost_with_version,
		sumIf(cost, notEmpty(revision)) AS cost_with_revision,
		sumIf(cost, notEmpty(repository)) AS cost_with_repository,
		sumIf(cost, notEmpty(code_file)) AS cost_with_file,
		sumIf(cost, ParentSpanId != '') AS cost_with_parent,
		uniqExact(ServiceName) AS services
	FROM llm`;
}

/**
 * Retries: two or more calls from the same parent span, to the same model,
 * by the same operation, at least one of which failed. What a failed attempt
 * recorded as cost is the money; the attempts themselves are the evidence.
 */
export function retriesSql(table: string): string {
	return `WITH ${llmCte(table)},
	groups AS (
		SELECT
			ServiceName AS service, SpanName AS operation, model,
			any(provider) AS provider,
			count() AS g_attempts,
			countIf(is_error) AS g_failed,
			sumIf(cost, is_error) AS g_failed_cost,
			sum(cost) AS g_cost,
			any(TraceId) AS trace_id,
			argMax(SpanId, is_error) AS span_id
		FROM llm
		WHERE ParentSpanId != ''
		GROUP BY TraceId, ParentSpanId, service, operation, model
		HAVING g_attempts >= 2 AND g_failed >= 1
	)
	SELECT
		service, operation, model,
		any(provider) AS provider,
		count() AS groups,
		sum(g_attempts) AS attempts,
		sum(g_failed) AS failed,
		sum(g_failed_cost) AS failed_cost,
		sum(g_cost) AS cost,
		max(g_attempts) AS max_attempts,
		groupArray(3)(trace_id) AS example_trace_ids,
		groupArray(3)(span_id) AS example_span_ids
	FROM groups
	GROUP BY service, operation, model
	ORDER BY sum(g_failed_cost) DESC, sum(g_failed) DESC
	LIMIT 200`;
}

/**
 * Redundant calls: the same operation sending the same model a prompt of the
 * same size (and the same content, when content is kept) more than once in
 * one trace, within five minutes, with every call succeeding. All but one of
 * them bought an answer the code already had.
 */
export function redundantSql(table: string, minInputTokens: number, maxGapSeconds: number): string {
	const minTokens = Math.max(1, Math.floor(minInputTokens));
	const gap = Math.max(1, Math.floor(maxGapSeconds));
	return `WITH ${llmCte(table)},
	groups AS (
		SELECT
			ServiceName AS service, SpanName AS operation, model,
			any(provider) AS provider,
			count() AS g_calls,
			sum(cost) AS g_cost,
			max(content_hash) != 0 AS content_matched,
			any(TraceId) AS trace_id,
			argMax(SpanId, Timestamp) AS span_id
		FROM llm
		WHERE NOT is_error AND input_tokens >= ${minTokens}
		GROUP BY TraceId, service, operation, model, input_tokens, content_hash
		HAVING g_calls >= 2 AND dateDiff('second', min(Timestamp), max(Timestamp)) <= ${gap}
	)
	SELECT
		service, operation, model,
		any(provider) AS provider,
		count() AS groups,
		sum(g_calls) AS calls,
		sum(g_calls - 1) AS extra_calls,
		sum(g_cost) AS cost,
		sum(g_cost * (g_calls - 1) / g_calls) AS wasted_cost,
		countIf(content_matched) AS content_matched_groups,
		groupArray(3)(trace_id) AS example_trace_ids,
		groupArray(3)(span_id) AS example_span_ids
	FROM groups
	GROUP BY service, operation, model
	ORDER BY sum(g_cost * (g_calls - 1) / g_calls) DESC, sum(g_calls - 1) DESC
	LIMIT 200`;
}

/**
 * One row per (service, build): what each release spent, and how many
 * requests (traces) it served, so cost, tokens and calls per request can be
 * compared between the latest build of a service and the one before it.
 * A build is service.version, else the VCS revision (VERSION_EXPR); spans
 * with neither are left out. first_seen orders builds within a service.
 */
export function versionsSql(table: string, limit = 500): string {
	const rows = Math.max(1, Math.min(2000, Math.floor(limit)));
	// Every column is qualified: an output alias with a column's name would
	// otherwise be read inside the aggregates that define it.
	return `WITH ${llmCte(table)}
	SELECT
		llm.ServiceName AS service,
		llm.version AS version,
		argMaxIf(llm.revision, llm.Timestamp, notEmpty(llm.revision)) AS revision,
		anyIf(llm.repository, notEmpty(llm.repository)) AS repository,
		anyIf(llm.ref_name, notEmpty(llm.ref_name)) AS ref_name,
		count() AS calls,
		uniqExact(llm.TraceId) AS requests,
		sum(llm.cost) AS cost,
		sum(llm.input_tokens) AS input_tokens,
		sum(llm.output_tokens) AS output_tokens,
		countIf(llm.is_error) AS errors,
		toUnixTimestamp64Milli(min(llm.Timestamp)) AS first_seen_ms,
		toUnixTimestamp64Milli(max(llm.Timestamp)) AS last_seen_ms,
		argMax(llm.TraceId, llm.cost) AS example_trace_id,
		argMax(llm.SpanId, llm.cost) AS example_span_id
	FROM llm
	WHERE notEmpty(llm.version)
	GROUP BY service, version
	ORDER BY service ASC, first_seen_ms DESC
	LIMIT 20 BY service
	LIMIT ${rows}`;
}
