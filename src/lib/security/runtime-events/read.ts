import { consoleLog } from "@/utils/log";
import { dataCollector, OTEL_LOGS_TABLE_NAME } from "@/lib/platform/common";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import {
	buildWafEventQuery,
	buildEdgeActorsQuery,
	buildEdgeAppActivityQuery,
	buildEdgeInsightQueries,
	buildEdgeRouteModesQuery,
	buildTetragonQueries,
	buildWafQueries,
	stepFor,
	toBuckets,
	toEdgeActor,
	toInsights,
	toSummary,
	toTetragonRow,
	toWafRow,
	type EdgeActorRow,
	ALL_RUNTIME_PARTS,
	RUNTIME_PARTS,
	type RuntimeEventSource,
	type RuntimePart,
	type RuntimeEventsAnswer,
	type RuntimeFilters,
	type RuntimeWindow,
	type WafEventRow,
	type WafFilters,
} from "@/lib/security/runtime-events/shared";

// SHIELD: runtime events — WAF and Tetragon events read back from the data
// source's own otel_traces and otel_logs. The database is the tenant
// boundary (lib/platform/traces/clickhouse-read.ts): the caller's config is
// resolved by the route, never named by the request.

const SETTINGS = { max_execution_time: 20 };

type Rows = Record<string, unknown>[];

async function readTraces(databaseConfigId: string, build: (table: string) => { sql: string; params: Record<string, unknown> }): Promise<Rows> {
	const scope = await traceReadScope(databaseConfigId);
	const { sql, params } = build(scope.table);
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: SETTINGS });
	if (err) throw new Error(typeof err === "string" ? err : "WAF events could not be read.");
	return (Array.isArray(data) ? data : []) as Rows;
}

async function readLogs(databaseConfigId: string, built: { sql: string; params: Record<string, unknown> }): Promise<Rows> {
	const { data, err } = await dataCollector({ query: built.sql, query_params: built.params, clickhouse_settings: SETTINGS }, "query", databaseConfigId);
	if (err) throw new Error(typeof err === "string" ? err : "Tetragon events could not be read.");
	return (Array.isArray(data) ? data : []) as Rows;
}

/** SHIELD: security event page — one request's Edge events (by its trace id), newest first. */
export async function readWafEventsOfTrace(databaseConfigId: string, traceId: string, window: RuntimeWindow): Promise<WafEventRow[]> {
	return (await readTraces(databaseConfigId, (table) => buildWafEventQuery(table, traceId, window))).map(toWafRow);
}

/** SHIELD: the clients behind matching Edge events. The caller must be allowed full addresses. */
export async function readEdgeActors(databaseConfigId: string, window: RuntimeWindow, filters: WafFilters): Promise<EdgeActorRow[]> {
	return (await readTraces(databaseConfigId, (table) => buildEdgeActorsQuery(table, window, filters))).map(toEdgeActor);
}

/** SHIELD: Application security — the WAF mode Edge last reported on each route. */
export async function readEdgeRouteModes(databaseConfigId: string, window: RuntimeWindow): Promise<{ route: string; mode: string }[]> {
	const rows = await readTraces(databaseConfigId, (table) => buildEdgeRouteModesQuery(table, window));
	return rows.map((r) => ({ route: String(r.route ?? ""), mode: String(r.mode ?? "") }));
}

const isoOf = (value: unknown): string | null => {
	const text = typeof value === "string" ? value : "";
	if (!text || text.startsWith("1970")) return null;
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** SHIELD: WAF & RASP — each route's decisions and last reported mode. */
export async function readEdgeAppActivity(databaseConfigId: string, window: RuntimeWindow) {
	return (await readTraces(databaseConfigId, (table) => buildEdgeAppActivityQuery(table, window))).map((r) => ({
		route: String(r.route ?? ""),
		app: String(r.app ?? ""),
		blocked: Number(r.blocked) || 0,
		monitored: Number(r.monitored) || 0,
		mode: String(r.mode ?? ""),
		modeAt: isoOf(r.mode_at),
		lastSeen: isoOf(r.last_seen),
	}));
}

export async function readRuntimeEvents(
	databaseConfigId: string,
	source: RuntimeEventSource,
	window: RuntimeWindow,
	filters: RuntimeFilters,
	limit: number,
	withInsights = false,
	parts: ReadonlySet<RuntimePart> = ALL_RUNTIME_PARTS
): Promise<RuntimeEventsAnswer> {
	const stepSeconds = stepFor(window);
	// SHIELD: security overview perf — a part not asked for is not read.
	const only = (key: RuntimePart, read: () => Promise<Rows>): Promise<Rows> => (parts.has(key) ? read() : Promise.resolve([]));
	if (source === "waf") {
		const part = (key: RuntimePart) => only(key, () => readTraces(databaseConfigId, (table) => buildWafQueries(table, window, filters, limit)[key]));
		// SHIELD: the Edge report, read with the list over the same filters.
		const keys = ["byCategory", "rules", "routes", "clients", "hosts", "paths", "clientKinds", "totals"] as const;
		const insight = (key: (typeof keys)[number]) => readTraces(databaseConfigId, (table) => buildEdgeInsightQueries(table, window, filters)[key]);
		// SHIELD: the summary panels are the slowest reads over a long window; one that
		// times out leaves the panels out, never the events the page is for.
		let insightsFailed = false;
		const [[list, series, summary, top], extra] = await Promise.all([
			Promise.all([part("list"), part("series"), part("summary"), part("top")]),
			withInsights
				? Promise.all(keys.map(insight)).catch((err) => {
						insightsFailed = true;
						consoleLog(`Edge report panels failed: ${err instanceof Error ? err.name : "error"}`);
						return null;
					})
				: Promise.resolve(null),
		]);
		const insights = extra ? toInsights(Object.fromEntries(keys.map((k, i) => [k, extra[i]])) as Parameters<typeof toInsights>[0]) : undefined;
		return { source, rows: list.map(toWafRow), series: toBuckets(series), summary: toSummary(summary, top), stepSeconds, insights, ...(insightsFailed ? { insightsFailed } : {}) };
	}
	const q = buildTetragonQueries(OTEL_LOGS_TABLE_NAME, window, filters, limit);
	const [list, series, summary, top] = await Promise.all(RUNTIME_PARTS.map((key) => only(key, () => readLogs(databaseConfigId, q[key]))));
	return { source, rows: list.map(toTetragonRow), series: toBuckets(series), summary: toSummary(summary, top), stepSeconds };
}
