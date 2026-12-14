/**
 * What a span talked to.
 *
 * The traffic map draws an agent as a hub and everything it reached as a
 * spoke. A spoke is a (kind, target) pair derived from the span's own
 * attributes, the same way Wireshark derives a conversation from a packet's
 * addresses:
 *
 *  - `model`    the model an LLM span asked for (`gen_ai.request.model`, or
 *               the model the provider answered with)
 *  - `tool`     each tool named on the span (`gen_ai.tool.name`, which some
 *               instrumentations record as a comma-separated list)
 *  - `database` the database system and name of a DB client span
 *  - `host`     the remote host of any other outbound call. An LLM or DB
 *               span already has a better name, so it is not also a host.
 *  - `agent`    another agent: the `peer.service` the span called, or the
 *               agent an `invoke_agent` span handed off to
 *
 * One span can reach several targets (an LLM call that picked two tools), so
 * the expression is an array of (kind, target) tuples meant for ARRAY JOIN.
 * Only names leave this expression — never prompts, completions or payloads.
 */

export const TRAFFIC_TARGET_KINDS = ["model", "tool", "database", "host", "agent"] as const;
export type TrafficTargetKind = (typeof TRAFFIC_TARGET_KINDS)[number];

export function isTrafficTargetKind(value: unknown): value is TrafficTargetKind {
	return typeof value === "string" && (TRAFFIC_TARGET_KINDS as readonly string[]).includes(value);
}

export const HEALTHY_STATUS_VALUES = ["STATUS_CODE_OK", "STATUS_CODE_UNSET", "Ok", "Unset"];

export const SPAN_ERROR_SQL = `StatusCode NOT IN (${HEALTHY_STATUS_VALUES.map((s) => `'${s}'`).join(", ")})`;

const attr = (key: string) => `SpanAttributes['${key}']`;
const firstSet = (...exprs: string[]) =>
	exprs.reduceRight((rest, expr) => `if(${expr} != '', ${expr}, ${rest})`);

const MODEL_SQL = firstSet(attr("gen_ai.request.model"), attr("gen_ai.response.model"), "''");
const DATABASE_SYSTEM_SQL = attr("db.system");
const DATABASE_NAME_SQL = firstSet(attr("db.namespace"), attr("db.name"), "''");
const DATABASE_SQL = `if(${DATABASE_SYSTEM_SQL} = '', '', if(${DATABASE_NAME_SQL} = '', ${DATABASE_SYSTEM_SQL}, concat(${DATABASE_SYSTEM_SQL}, '/', ${DATABASE_NAME_SQL})))`;
const HOST_SQL = `if(${MODEL_SQL} != '' OR ${DATABASE_SYSTEM_SQL} != '', '', lower(${firstSet(
	attr("server.address"),
	attr("net.peer.name"),
	`domain(${attr("url.full")})`,
	`domain(${attr("http.url")})`,
	attr("http.host"),
	"''"
)}))`;
const AGENT_SQL = firstSet(
	attr("peer.service"),
	`if(${attr("gen_ai.operation.name")} = 'invoke_agent' AND ${attr("gen_ai.agent.name")} != ServiceName, ${attr("gen_ai.agent.name")}, '')`,
	"''"
);
const TOOLS_SQL = `arrayMap(t -> ('tool', trimBoth(t)), splitByString(',', ${attr("gen_ai.tool.name")}))`;

/** Every (kind, target) the span reached, empty targets dropped. */
export const TRAFFIC_TARGETS_SQL = `arrayFilter(t -> t.2 != '', arrayConcat([('model', ${MODEL_SQL}), ('database', ${DATABASE_SQL}), ('host', ${HOST_SQL}), ('agent', ${AGENT_SQL})], ${TOOLS_SQL}))`;

/** The provider behind a model span, for labelling the model node. */
export const TRAFFIC_PROVIDER_SQL = firstSet(attr("gen_ai.provider.name"), attr("gen_ai.system"), "''");

// SHIELD: a coding-agent session summary repeats the tokens (and, once priced,
// the cost) of the turns under it, so spend is read from the turns alone —
// the same rule the Costs page follows.
const NOT_SESSION_SUMMARY_SQL = `${attr("coding_agent.session.outcome")} = ''`;
const turnsOnly = (value: string) => `if(${NOT_SESSION_SUMMARY_SQL}, ${value}, 0)`;

export const TRAFFIC_INPUT_TOKENS_SQL = turnsOnly(`toFloat64OrZero(${firstSet(attr("gen_ai.usage.input_tokens"), attr("gen_ai.usage.prompt_tokens"), "''")})`);
export const TRAFFIC_OUTPUT_TOKENS_SQL = turnsOnly(`toFloat64OrZero(${firstSet(attr("gen_ai.usage.output_tokens"), attr("gen_ai.usage.completion_tokens"), "''")})`);
export const TRAFFIC_COST_SQL = turnsOnly(`toFloat64OrZero(${attr("gen_ai.usage.cost")})`);

/** Span-level filter: the span reached this exact target. */
export function trafficTargetPredicate(
	kind: TrafficTargetKind,
	target: string,
	escape: (value: string) => string
): string {
	return `has(${TRAFFIC_TARGETS_SQL}, ('${kind}', '${escape(target)}'))`;
}

export function trafficNodeId(kind: TrafficTargetKind, target: string): string {
	return `${kind}:${target}`;
}

// SHIELD: fan-out — what inside a target was used, two levels deep, from what
// the span already records. Level 1 groups (a program, a folder, a route, a
// database operation); level 2 is the thing itself (a command, a file, a
// table). Coding-agent file paths and URLs live in the tool's arguments, which
// are only captured in full content-capture mode; Bash commands are captured
// (scrubbed, and truncated below full mode) in metadata mode too.
const COMMAND_SQL = attr("coding_agent.tool.command");
const ARGS_SQL = attr("gen_ai.tool.call.arguments");
const arg = (key: string) => `JSONExtractString(${ARGS_SQL}, '${key}')`;
const FILE_SQL = firstSet(arg("file_path"), arg("notebook_path"), arg("path"), "''");
const FETCH_URL_SQL = arg("url");
const SUBAGENT_SQL = firstSet(arg("subagent_type"), attr("coding_agent.subagent.type"), "''");
const PROGRAM_SQL = `arrayElement(splitByChar('/', arrayElement(splitByWhitespace(trimBoth(${COMMAND_SQL})), 1)), -1)`;
const FOLDER_SQL = `arrayStringConcat(arraySlice(splitByChar('/', ${FILE_SQL}), -3, 2), '/')`;
const BASENAME_SQL = `arrayElement(splitByChar('/', ${FILE_SQL}), -1)`;
const HTTP_METHOD_SQL = firstSet(attr("http.request.method"), attr("http.method"), "''");
const HTTP_ROUTE_SQL = firstSet(attr("http.route"), `path(${attr("url.full")})`, attr("url.path"), `path(${attr("http.url")})`, attr("http.target"), "''");
const DB_STATEMENT_SQL = firstSet(attr("db.query.text"), attr("db.statement"), "''");
const DB_OPERATION_SQL = firstSet(attr("db.operation.name"), attr("db.operation"), `upper(arrayElement(splitByWhitespace(trimBoth(${DB_STATEMENT_SQL})), 1))`, "''");
const DB_TABLE_SQL = firstSet(attr("db.collection.name"), attr("db.sql.table"), "''");

/**
 * SHIELD: live drill-down — what one span acted on, for a list of calls: a
 * coding agent's command, else its file, its fetched URL, an HTTP route or a
 * database operation and table. The same attributes the fan-out reads, so
 * nothing new is collected; a file path is there only in full content capture.
 */
export const SPAN_SUBJECT_SQL = `multiIf(
	${COMMAND_SQL} != '', substring(replaceRegexpAll(trimBoth(${COMMAND_SQL}), '\\s+', ' '), 1, 200),
	${FILE_SQL} != '', ${FILE_SQL},
	${FETCH_URL_SQL} != '', ${FETCH_URL_SQL},
	${HTTP_ROUTE_SQL} != '', trimBoth(concat(${HTTP_METHOD_SQL}, ' ', ${HTTP_ROUTE_SQL})),
	${DB_OPERATION_SQL} != '', trimBoth(concat(${DB_OPERATION_SQL}, ' ', ${DB_TABLE_SQL})),
	'')`;

/** Level-1 branch of the target `t` (a (kind, target) tuple) this span reached. */
export const FANOUT_LEVEL1_SQL = `multiIf(
	t.1 = 'tool' AND ${COMMAND_SQL} != '', ${PROGRAM_SQL},
	t.1 = 'tool' AND ${FILE_SQL} != '', if(${FOLDER_SQL} = '', '/', ${FOLDER_SQL}),
	t.1 = 'tool' AND ${FETCH_URL_SQL} != '', domain(${FETCH_URL_SQL}),
	t.1 = 'tool' AND ${SUBAGENT_SQL} != '', ${SUBAGENT_SQL},
	t.1 = 'host' AND ${HTTP_ROUTE_SQL} != '', trimBoth(concat(${HTTP_METHOD_SQL}, ' ', ${HTTP_ROUTE_SQL})),
	t.1 = 'database', ${DB_OPERATION_SQL},
	t.1 = 'model', ${attr("gen_ai.operation.name")},
	'')`;

/** Level-2 branch, under level 1. */
export const FANOUT_LEVEL2_SQL = `multiIf(
	t.1 = 'tool' AND ${COMMAND_SQL} != '', substring(replaceRegexpAll(trimBoth(${COMMAND_SQL}), '\\\\s+', ' '), 1, 80),
	t.1 = 'tool' AND ${FILE_SQL} != '', ${BASENAME_SQL},
	t.1 = 'tool' AND ${FETCH_URL_SQL} != '', path(${FETCH_URL_SQL}),
	t.1 = 'database', ${DB_TABLE_SQL},
	'')`;
