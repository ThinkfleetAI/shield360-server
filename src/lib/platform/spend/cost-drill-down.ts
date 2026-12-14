import { dataCollector, OTEL_TRACES_TABLE_NAME } from "@/lib/platform/common";
import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import { attributeNotEmptySql } from "@/lib/clickhouse-attribute";
import { appCostExprs } from "./app-cost-rollup";
import { APP_NAME_SQL } from "./app-cost";
import { consoleLog } from "@/utils/log";

// SHIELD: entity cost guardrails — the deep cost drill-down: who is spending,
// on which applications, with which models, and how much it costs. Groups AI
// trace spend by four dimensions and returns the top entries in each.

const e = appCostExprs();
const finiteSum = (cost: string) => `sum(if(isFinite(${cost}), ${cost}, 0))`;
const tokenSum = (input: string, output: string) => `sum(toInt64OrZero(${input}) + toInt64OrZero(${output}))`;

const PERSON_SQL = `coalesce(nullIf(SpanAttributes['gen_ai.user'], ''), nullIf(ResourceAttributes['shield360.person'], ''), '')`;
const AGENT_SQL = `coalesce(nullIf(SpanAttributes['gen_ai.agent.name'], ''), nullIf(ResourceAttributes['shield360.agent'], ''), '')`;

type DrillRow = { name: string; email?: string; cost: number; tokens: number; requests: number };

export type DrillDownResult = {
	total: { cost: number; tokens: number; requests: number; prevCost: number };
	byApp: DrillRow[];
	byPerson: DrillRow[];
	byModel: DrillRow[];
	byAgent: DrillRow[];
};

async function run(query: string, params: Record<string, string>, tenantId: string, label: string): Promise<Record<string, unknown>[]> {
	const { data, err } = await dataCollector({ query, query_params: params }, "query", tenantId);
	if (err) {
		consoleLog(`Drill-down ${label} failed: ${typeof err === "string" ? err.slice(0, 200) : "error"}`);
		return [];
	}
	return (data as Record<string, unknown>[]) || [];
}

function toRows(data: Record<string, unknown>[], nameKey = "name"): DrillRow[] {
	return data.map((row) => ({
		name: String(row[nameKey] ?? ""),
		...(row.email !== undefined ? { email: String(row.email ?? "") } : {}),
		cost: Number(row.cost) || 0,
		tokens: Number(row.tokens) || 0,
		requests: Number(row.requests) || 0,
	})).filter((row) => row.name && row.cost > 0).sort((a, b) => b.cost - a.cost).slice(0, 100);
}

export async function costDrillDown(tenantId: string, period: "monthly" | "yearly", zone: string): Promise<DrillDownResult> {
	const now = new Date();
	const start = period === "yearly"
		? new Date(Date.UTC(now.getUTCFullYear(), 0, 1))
		: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
	const end = now;
	const prevStart = period === "yearly"
		? new Date(Date.UTC(now.getUTCFullYear() - 1, 0, 1))
		: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
	const prevEnd = start;

	const baseWhere = `Timestamp >= parseDateTime64BestEffort({start:String}) AND Timestamp < parseDateTime64BestEffort({end:String}) AND ${attributeNotEmptySql(e.cost)} AND ${EXCLUDE_CODING_AGENT_WHERE}`;
	const prevWhere = `Timestamp >= parseDateTime64BestEffort({prevStart:String}) AND Timestamp < parseDateTime64BestEffort({prevEnd:String}) AND ${attributeNotEmptySql(e.cost)} AND ${EXCLUDE_CODING_AGENT_WHERE}`;

	const params = { start: start.toISOString(), end: end.toISOString(), prevStart: prevStart.toISOString(), prevEnd: prevEnd.toISOString(), zone };

	const [totalRows, prevRows, appRows, personRows, modelRows, agentRows] = await Promise.all([
		run(`SELECT ${finiteSum(e.cost)} AS cost, ${tokenSum(e.input, e.output)} AS tokens, count() AS requests FROM ${OTEL_TRACES_TABLE_NAME} WHERE ${baseWhere}`, params, tenantId, "total"),
		run(`SELECT ${finiteSum(e.cost)} AS cost FROM ${OTEL_TRACES_TABLE_NAME} WHERE ${prevWhere}`, params, tenantId, "prev"),
		run(`SELECT ${APP_NAME_SQL} AS name, ${finiteSum(e.cost)} AS cost, ${tokenSum(e.input, e.output)} AS tokens, count() AS requests FROM ${OTEL_TRACES_TABLE_NAME} WHERE ${baseWhere} GROUP BY name ORDER BY cost DESC LIMIT 100`, params, tenantId, "byApp"),
		run(`SELECT ${PERSON_SQL} AS name, ${finiteSum(e.cost)} AS cost, ${tokenSum(e.input, e.output)} AS tokens, count() AS requests FROM ${OTEL_TRACES_TABLE_NAME} WHERE ${baseWhere} GROUP BY name ORDER BY cost DESC LIMIT 100`, params, tenantId, "byPerson"),
		run(`SELECT ${e.model} AS name, ${finiteSum(e.cost)} AS cost, ${tokenSum(e.input, e.output)} AS tokens, count() AS requests FROM ${OTEL_TRACES_TABLE_NAME} WHERE ${baseWhere} GROUP BY name ORDER BY cost DESC LIMIT 100`, params, tenantId, "byModel"),
		run(`SELECT ${AGENT_SQL} AS name, ${finiteSum(e.cost)} AS cost, ${tokenSum(e.input, e.output)} AS tokens, count() AS requests FROM ${OTEL_TRACES_TABLE_NAME} WHERE ${baseWhere} GROUP BY name ORDER BY cost DESC LIMIT 100`, params, tenantId, "byAgent"),
	]);

	const total = totalRows[0] || {};
	const prev = prevRows[0] || {};

	return {
		total: { cost: Number(total.cost) || 0, tokens: Number(total.tokens) || 0, requests: Number(total.requests) || 0, prevCost: Number(prev.cost) || 0 },
		byApp: toRows(appRows),
		byPerson: toRows(personRows),
		byModel: toRows(modelRows),
		byAgent: toRows(agentRows),
	};
}
