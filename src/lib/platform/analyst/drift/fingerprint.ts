import { IS_TOOL_SPAN_SQL, TOOL_NAME_SQL } from "@/lib/platform/agent-loop/sql";
import { ch, num } from "@/lib/platform/collector/queries";
import { dimensionSql, fieldSql, signalByKey } from "@/lib/platform/detections/signals";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { TOOL_CATEGORIES, type DriftSubjectType, type ToolCategory } from "../types";
import { BYPASS_MODES, DOMAIN_SQL, MCP_SERVER_SQL, NETWORK_TOOLS, READ_TOOLS, sqlList } from "../stories/gather";

// Behaviour fingerprints: per agent, person and MCP server, what a week of
// coding-agent activity looked like, from the runtime traces — the mix of
// tool calls, how many distinct destinations and models, the error and retry
// rates, the share of calls with permission prompts bypassed, the volume and
// the hours of the day it was active — for this week and for the four weeks
// before it.
//
// Only counts leave ClickHouse. Destinations, models and hours are compared
// inside the query (how many this week were not seen in the baseline) and
// returned as numbers; a domain or a model name never reaches the app, let
// alone a model. Traces are read on the tenant's own database connection;
// the window is whole UTC days (the five weeks before today) and the result
// has a LIMIT.

export const DRIFT_WEEK_DAYS = 7;
export const BASELINE_WEEKS = 4;
/** Subjects one query returns at most: the busiest this week. */
export const DRIFT_SUBJECT_LIMIT = 2_000;
/** A subject needs at least this many tool calls this week to be compared at all. */
export const MIN_CURRENT_CALLS = 20;

const DAY_MS = 86_400_000;
const WRITE_TOOLS = ["Write", "Edit", "MultiEdit", "write_file", "edit_file", "NotebookEdit", "apply_patch", "str_replace", "create_file"];
const EXECUTE_TOOLS = ["Bash", "run_terminal_cmd", "shell", "terminal", "exec", "BashOutput", "KillShell"];
const WEB_TOOLS = NETWORK_TOOLS.filter((t) => !EXECUTE_TOOLS.includes(t));

const signal = () => {
	const s = signalByKey("agent_tool_calls");
	if (!s) throw new Error("The agent_tool_calls signal is not in the catalog.");
	return s;
};
const dim = (d: "person" | "agent" | "call") => dimensionSql(signal(), d) || "''";

const SUBJECT_SQL: Record<DriftSubjectType, () => string> = {
	agent: () => dim("agent"),
	person: () => dim("person"),
	mcp_server: () => MCP_SERVER_SQL,
};

const MODEL_SQL = `coalesce(nullIf(SpanAttributes['gen_ai.request.model'], ''), nullIf(SpanAttributes['gen_ai.response.model'], ''), '')`;
const CATEGORY_SQL = `multiIf(${MCP_SERVER_SQL} != '', 'mcp', ${TOOL_NAME_SQL} IN (${sqlList(READ_TOOLS)}), 'read', ${TOOL_NAME_SQL} IN (${sqlList(WRITE_TOOLS)}), 'write', ${TOOL_NAME_SQL} IN (${sqlList(EXECUTE_TOOLS)}), 'execute', ${TOOL_NAME_SQL} IN (${sqlList(WEB_TOOLS)}), 'network', 'other')`;

export type DriftWeeks = { baselineStart: Date; currentStart: Date; end: Date };

/** This week is the seven whole UTC days before today; the baseline, the four weeks before that. */
export function driftWeeks(now: Date): DriftWeeks {
	const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
	const currentStart = new Date(end.getTime() - DRIFT_WEEK_DAYS * DAY_MS);
	return { baselineStart: new Date(currentStart.getTime() - BASELINE_WEEKS * DRIFT_WEEK_DAYS * DAY_MS), currentStart, end };
}

export function fingerprintQuery(subjectType: DriftSubjectType, weeks: DriftWeeks): string {
	const cur = "cur";
	const both = (expr: string, alias: string) => `countIf(${cur} AND ${expr}) AS ${alias}_cur, countIf(NOT ${cur} AND ${expr}) AS ${alias}_base`;
	const sets = (expr: string, alias: string, curCap: number, baseCap: number) =>
		`groupUniqArrayIf(${curCap})(${expr}, ${cur} AND ${expr} != '') AS ${alias}_cur_set, groupUniqArrayIf(${baseCap})(${expr}, NOT ${cur} AND ${expr} != '') AS ${alias}_base_set`;
	const counted = (alias: string) =>
		`length(${alias}_cur_set) AS ${alias}_cur, length(${alias}_base_set) AS ${alias}_base, length(arrayFilter(x -> NOT has(${alias}_base_set, x), ${alias}_cur_set)) AS ${alias}_new`;
	const startSec = Math.floor(weeks.baselineStart.getTime() / 1000);
	return `SELECT s, calls_cur, calls_base, base_weeks, ${TOOL_CATEGORIES.map((c) => `${c}_cur, ${c}_base`).join(", ")},
		err_cur, err_base, retry_cur, retry_base, bypass_cur, bypass_base,
		${counted("dest")}, ${counted("model")}, ${counted("hour")}
	FROM (
		SELECT s,
			countIf(${cur} AND is_tool) AS calls_cur, countIf(NOT ${cur} AND is_tool) AS calls_base,
			uniqExactIf(week, NOT ${cur} AND is_tool) AS base_weeks,
			${TOOL_CATEGORIES.map((c) => both(`is_tool AND cat = '${c}'`, c)).join(",\n\t\t\t")},
			${both("is_tool AND err", "err")},
			countIf(${cur} AND is_tool) - uniqExactIf(call_id, ${cur} AND is_tool) AS retry_cur,
			countIf(NOT ${cur} AND is_tool) - uniqExactIf(call_id, NOT ${cur} AND is_tool) AS retry_base,
			${both("is_tool AND bypass", "bypass")},
			${sets("dest", "dest", 500, 2000)},
			${sets("model", "model", 100, 500)},
			${sets("hour", "hour", 24, 24)}
		FROM (
			SELECT ${SUBJECT_SQL[subjectType]()} AS s,
				${IS_TOOL_SPAN_SQL} AS is_tool,
				${CATEGORY_SQL} AS cat,
				Timestamp >= ${ch(weeks.currentStart)} AS ${cur},
				intDiv(toUnixTimestamp(Timestamp) - ${startSec}, ${DRIFT_WEEK_DAYS * 86_400}) AS week,
				toString(StatusCode) IN ('Error', 'STATUS_CODE_ERROR') AS err,
				${dim("call")} AS call_id,
				${fieldSql(signal(), "permission_mode")} IN (${sqlList(BYPASS_MODES)}) AS bypass,
				if(${MCP_SERVER_SQL} != '', concat('mcp:', ${MCP_SERVER_SQL}), ${DOMAIN_SQL}) AS dest,
				${MODEL_SQL} AS model,
				toString(toHour(Timestamp)) AS hour
			FROM ${OTEL_TABLES.traces}
			WHERE Timestamp >= ${ch(weeks.baselineStart)} AND Timestamp < ${ch(weeks.end)} AND (${IS_TOOL_SPAN_SQL} OR ${MODEL_SQL} != '')
		)
		WHERE s != ''
		GROUP BY s
		HAVING calls_cur >= ${MIN_CURRENT_CALLS}
		ORDER BY calls_cur DESC
		LIMIT ${DRIFT_SUBJECT_LIMIT}
	)`;
}

export type Period = {
	calls: number;
	mix: Record<ToolCategory, number>;
	errors: number;
	retries: number;
	bypass: number;
	destinations: number;
	models: number;
	hours: number;
};

export type Fingerprints = {
	subjectType: DriftSubjectType;
	subject: string;
	/** Weeks of the baseline with any tool calls. */
	baselineWeeks: number;
	/** This week. */
	current: Period;
	/** The four weeks before it, added up. */
	baseline: Period;
	/** Destinations, models and hours of the day seen this week and not in the baseline. */
	added: { destinations: number; models: number; hours: number };
};

/** A query row as fingerprints. */
export function toFingerprints(subjectType: DriftSubjectType, r: Record<string, unknown>): Fingerprints {
	const period = (suffix: "cur" | "base"): Period => ({
		calls: num(r[`calls_${suffix}`]),
		mix: Object.fromEntries(TOOL_CATEGORIES.map((c) => [c, num(r[`${c}_${suffix}`])])) as Record<ToolCategory, number>,
		errors: num(r[`err_${suffix}`]),
		retries: Math.max(0, num(r[`retry_${suffix}`])),
		bypass: num(r[`bypass_${suffix}`]),
		destinations: num(r[`dest_${suffix}`]),
		models: num(r[`model_${suffix}`]),
		hours: num(r[`hour_${suffix}`]),
	});
	return {
		subjectType,
		subject: String(r.s ?? "").trim(),
		baselineWeeks: num(r.base_weeks),
		current: period("cur"),
		baseline: period("base"),
		added: { destinations: num(r.dest_new), models: num(r.model_new), hours: num(r.hour_new) },
	};
}
