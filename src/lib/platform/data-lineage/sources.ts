import prisma from "@/lib/prisma";
import { dataCollector, intelligenceDataCollector, OTEL_TRACES_TABLE_NAME } from "@/lib/platform/common";
import { ch, readCollector, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { OUTCOME_SQL } from "@/lib/platform/compliance/guard-events";
import { AGENT_TOOL_CALLS_TABLE } from "@/lib/platform/agent-gateway/table-details";
import { listDictionary } from "@/lib/platform/data-gateway/store";
import { SPAN_ERROR_SQL, TRAFFIC_PROVIDER_SQL, TRAFFIC_TARGETS_SQL } from "@/lib/platform/traffic/targets";
import { consoleLog } from "@/utils/log";
import {
	accessFlows,
	buildReport,
	guardFlows,
	toolCallFlows,
	traceFlows,
	type AccessRecordRow,
	type GuardFlowRow,
	type GuardKindRow,
	type ToolCallFlowRow,
	type TraceFlowRow,
} from "./derive";
import { LINEAGE_LIMITS, type LineageFilters, type LineageFlow, type LineageOrigin, type LineageReport } from "./types";

// SHIELD: data lineage — reading the records Shield360 already keeps, for one
// environment (database config) and one window. Four origins, each read on
// its own so one that cannot be read leaves its flows out (and says so)
// rather than failing the report:
//
//   data_gateway   access records of governed reads (PostgreSQL)
//   mcp_gateway    agents' tool calls through the MCP gateway (ClickHouse)
//   guard          guard decisions: browser extension, AI proxy, coding-agent
//                  hooks and SDK (ClickHouse collector table)
//   traces         spans of the environment's own traces (ClickHouse)
//   registry       SHIELD: datasets people registered and linked to AI
//                  systems (PostgreSQL) — declared, not observed
//
// Every query selects identifiers, counts and times only. The columns that
// hold or describe values — a guard's findings, fingerprints, subject and
// override reason; a tool call's search text and error; an access record's
// purpose, filter fields and reason; any span attribute other than the names
// traffic/targets.ts derives — are never selected.

const ROWS = LINEAGE_LIMITS.rowsPerOrigin;
const GUARD_KEY = "source, target, client, model";

const missingTable = (err: unknown) => /UNKNOWN_TABLE|doesn't exist|does not exist/i.test(err instanceof Error ? err.message : String(err));

/** The guard-decision aggregates of one window, and the events per kind for the same grouping. */
export function guardQueries(tenantId: string, window: Window): { flows: string; kinds: string } {
	const from = `FROM ${COLLECTOR_TABLES.guardEvents} FINAL WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`;
	return {
		flows: `SELECT ${GUARD_KEY}, count() AS events,
				countIf(${OUTCOME_SQL} = 'allowed') AS allowed,
				countIf(${OUTCOME_SQL} IN ('warned', 'warned-sent')) AS warned,
				countIf(${OUTCOME_SQL} = 'redacted') AS redacted,
				countIf(${OUTCOME_SQL} = 'blocked') AS blocked,
				uniqExactIf(user_name, user_name != '') AS people,
				toString(min(occurred_at)) AS first_seen, toString(max(occurred_at)) AS last_seen
			${from} GROUP BY ${GUARD_KEY} ORDER BY events DESC LIMIT ${ROWS}`,
		kinds: `SELECT ${GUARD_KEY}, arrayJoin(splitByChar(',', kinds)) AS kind, count() AS events
			${from} AND kinds != '' GROUP BY ${GUARD_KEY}, kind ORDER BY events DESC LIMIT ${ROWS * 4}`,
	};
}

async function readGuard(tenantId: string, window: Window): Promise<LineageFlow[]> {
	const q = guardQueries(tenantId, window);
	try {
		const [rows, kinds] = await Promise.all([readCollector<GuardFlowRow>(q.flows, tenantId), readCollector<GuardKindRow>(q.kinds, tenantId)]);
		return guardFlows(rows, kinds);
	} catch (err) {
		if (missingTable(err)) return [];
		throw err;
	}
}

/** Agents' tool calls through the gateway. Data tools are left out: their access records say more. */
export function toolCallQuery(tenantId: string, window: Window): string {
	return `SELECT agent_id, any(agent_name) AS agent_name, tool, resource_kind, resource_id, count() AS events,
			countIf(outcome = 'ok') AS ok, countIf(outcome = 'ok' AND redactions > 0) AS redacted,
			countIf(outcome = 'denied') AS denied, countIf(outcome NOT IN ('ok', 'denied')) AS errors,
			toString(min(created_at)) AS first_seen, toString(max(created_at)) AS last_seen
		FROM ${AGENT_TOOL_CALLS_TABLE}
		WHERE ${tenantPredicate(tenantId)} AND method = 'call_tool' AND resource_kind != 'data'
			AND created_at >= ${ch(window.start)} AND created_at <= ${ch(window.end)}
		GROUP BY agent_id, tool, resource_kind, resource_id ORDER BY events DESC LIMIT ${ROWS}`;
}

async function readToolCalls(tenantId: string, window: Window): Promise<LineageFlow[]> {
	const { data, err } = await dataCollector({ query: toolCallQuery(tenantId, window) }, "query", tenantId);
	if (err) {
		if (missingTable(err)) return [];
		throw err instanceof Error ? err : new Error(String(err));
	}
	const rows = (Array.isArray(data) ? data : []) as ToolCallFlowRow[];
	const ids = Array.from(new Set(rows.map((r) => r.resource_id).filter((id) => typeof id === "string" && id))).slice(0, ROWS);
	// Names of the environment's own resources only: an id from another environment resolves to nothing.
	const resources = ids.length
		? await prisma.toolResource.findMany({ where: { databaseConfigId: tenantId, id: { in: ids } }, select: { id: true, name: true } })
		: [];
	return toolCallFlows(rows, new Map(resources.map((r) => [r.id, r.name])));
}

async function readAccessRecords(tenantId: string, window: Window): Promise<LineageFlow[]> {
	const [records, dictionary] = await Promise.all([
		prisma.dataAccessRecord.findMany({
			where: { databaseConfigId: tenantId, createdAt: { gte: window.start, lte: window.end } },
			// Names and counts only: not the purpose, the filter fields or the reason.
			select: { principalId: true, principalName: true, channel: true, tableName: true, fieldsClear: true, fieldsMasked: true, fieldsDenied: true, rowCount: true, outcome: true, createdAt: true },
			orderBy: { createdAt: "desc" },
			take: LINEAGE_LIMITS.accessRecords,
		}),
		listDictionary(tenantId),
	]);
	return accessFlows(records as AccessRecordRow[], dictionary);
}

/** Which service reached which database, model or tool. Names only, from traffic/targets.ts. */
export function traceQuery(window: Window): string {
	return `SELECT ServiceName AS app, t.1 AS kind, t.2 AS target,
			anyIf(${TRAFFIC_PROVIDER_SQL}, t.1 = 'model' AND ${TRAFFIC_PROVIDER_SQL} != '') AS provider,
			toUInt64(count()) AS events, toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors,
			toString(min(Timestamp)) AS first_seen, toString(max(Timestamp)) AS last_seen
		FROM ${OTEL_TRACES_TABLE_NAME}
		ARRAY JOIN arrayFilter(x -> x.1 IN ('model', 'tool', 'database'), ${TRAFFIC_TARGETS_SQL}) AS t
		WHERE Timestamp >= ${ch(window.start)} AND Timestamp <= ${ch(window.end)}
		GROUP BY app, kind, target ORDER BY events DESC LIMIT ${ROWS}`;
}

async function readTraces(tenantId: string, window: Window): Promise<LineageFlow[]> {
	// The environment's own traces database is the tenant boundary (traces/clickhouse-read.ts).
	const { data, err } = await intelligenceDataCollector({ query: traceQuery(window) }, "query", tenantId);
	if (err) {
		if (missingTable(err)) return [];
		throw err instanceof Error ? err : new Error(String(err));
	}
	return traceFlows((Array.isArray(data) ? data : []) as TraceFlowRow[]);
}

/**
 * SHIELD: dataset registry — the flows people declared: each registered
 * dataset linked to an AI system. Not windowed: a declaration stands until the
 * dataset is retired.
 */
async function readDeclared(tenantId: string): Promise<LineageFlow[]> {
	const [{ listDatasets }, { declaredFlows }] = await Promise.all([import("@/lib/platform/datasets/store"), import("@/lib/platform/datasets/lineage")]);
	return declaredFlows(await listDatasets(tenantId));
}

export type LineageReadOptions = { origins?: readonly LineageOrigin[] };

const READERS: Record<LineageOrigin, (tenantId: string, window: Window) => Promise<LineageFlow[]>> = {
	data_gateway: readAccessRecords,
	mcp_gateway: readToolCalls,
	guard: readGuard,
	traces: readTraces,
	registry: readDeclared,
};

/** Every flow of the window, and the origins that could not be read. */
export async function readLineageFlows(tenantId: string, window: Window, options: LineageReadOptions = {}): Promise<{ flows: LineageFlow[]; unavailable: LineageOrigin[] }> {
	tenantPredicate(tenantId); // throws on a malformed tenant before anything is read
	const origins = options.origins ?? (Object.keys(READERS) as LineageOrigin[]);
	const unavailable: LineageOrigin[] = [];
	const results = await Promise.all(
		origins.map(async (origin) => {
			try {
				return await READERS[origin](tenantId, window);
			} catch (err) {
				consoleLog(`Data lineage: ${origin} could not be read: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
				unavailable.push(origin);
				return [];
			}
		})
	);
	return { flows: results.flat(), unavailable: unavailable.sort() };
}

export async function getLineage(tenantId: string, window: Window, filters: LineageFilters = {}, maxFlows?: number): Promise<LineageReport> {
	const { flows, unavailable } = await readLineageFlows(tenantId, window);
	return buildReport(flows, window, filters, unavailable, maxFlows);
}
