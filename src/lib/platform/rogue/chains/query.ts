import { traceIdOf } from "@/lib/platform/collector/trace-ids";
import { CAP, emptyState, type ChainState } from "./classify";
import { EDGE_EVENT } from "./ingest";

// SHIELD: AI Defense — the two ClickHouse reads chains ever make. Pure: SQL
// and row parsing. Prod ClickHouse is small, so both are bounded hard:
//
//   backstop   for spans that did not pass through ingest (the bundled
//              collector writes the platform's own database), one
//              incremental read per environment per run over the Edge
//              request spans since the last read: at most MAX_STEP_MS (and
//              never more than an hour), grouped per client, only clients
//              with something to say (HAVING), at most MAX_ACTORS rows,
//              max_execution_time 10
//   traces     a RASP finding whose trace ingest has not shown us: the Edge
//              request spans of those trace ids only (TraceId IN the list,
//              at most MAX_TRACES, within TRACE_LOOKBACK_MS), a few columns
//
// No new raw-span scans beyond these two.

export const QUERY_SETTINGS = { max_execution_time: 10 };
export const MAX_ACTORS = 50;
export const MAX_TRACES = 200;
/** The backstop's step: a run reads at most this much new time. */
export const MAX_STEP_MS = 10 * 60_000;
/** A RASP finding's Edge span is looked for this far back (the event-path read). */
export const TRACE_LOOKBACK_MS = 15 * 60_000;

export type Built = { sql: string; params: Record<string, unknown> };

const attr = (key: string) => `SpanAttributes['${key}']`;
const STATUS = attr("http.response.status_code");
const ACTOR = `if(${attr("shield360.edge.client.ip")} != '', ${attr("shield360.edge.client.ip")}, ${attr("shield360.edge.client.network")})`;
const isEdge = (rule: string) => `(n = '${EDGE_EVENT}' AND ${rule})`;
const countEvents = (rule: string) => `arrayCount((n, a) -> ${isEdge(rule)}, Events.Name, Events.Attributes)`;
const listEvents = (key: string) =>
	`arrayFlatten(arrayMap((n, a) -> if(${isEdge("startsWith(a['shield360.edge.rule'], 'waf.')")}, splitByChar(',', a['${key}']), emptyArrayString()), Events.Name, Events.Attributes))`;

/** The window the backstop reads now: from its cursor (or MAX_STEP_MS ago) to now, never more than MAX_STEP_MS. */
export function backstopWindow(cursor: Date | null, now: Date): { start: Date; end: Date } {
	const end = now;
	const floor = now.getTime() - MAX_STEP_MS;
	const start = new Date(Math.max(floor, cursor ? cursor.getTime() : floor));
	return { start, end };
}

/** Edge request spans in [start, end), per client, only clients with something to say. */
export function buildBackstopQuery(table: string, window: { start: Date; end: Date }): Built {
	if (window.end.getTime() - window.start.getTime() > 3_600_000) throw new Error("chain window over an hour");
	const sql = `SELECT ${ACTOR} AS actor,
		count() AS requests,
		countIf(${STATUS} = '404') AS not_found,
		countIf(${STATUS} IN ('401', '403') AND ${attr("shield360.edge.answered")} = 'false') AS auth_failures,
		groupUniqArray(${CAP.paths})(${attr("shield360.edge.path")}) AS paths,
		groupUniqArray(${CAP.kinds})(${attr("shield360.edge.client.kind")}) AS kinds,
		sum(${countEvents("startsWith(a['shield360.edge.rule'], 'waf.') AND a['shield360.edge.rule'] != 'waf.failed'")}) AS waf,
		sum(${countEvents("a['shield360.edge.rule'] = 'waf.blocked'")}) AS waf_blocked,
		groupUniqArrayArray(${CAP.rules})(${listEvents("shield360.edge.waf.rules")}) AS waf_rules,
		groupUniqArrayArray(${CAP.categories})(${listEvents("shield360.edge.waf.attacks")}) AS waf_categories,
		sum(${countEvents("a['shield360.edge.rule'] IN ('deception.hit', 'deception.suspicious')")}) AS decoys,
		max(${countEvents("a['shield360.edge.rule'] = 'bot.fake'")}) AS fake_bot,
		groupUniqArray(${CAP.seconds})(toUInt32(toUnixTimestamp(Timestamp))) AS seconds,
		toUInt64(toUnixTimestamp64Milli(min(Timestamp))) AS first_ms,
		toUInt64(toUnixTimestamp64Milli(max(Timestamp))) AS last_ms,
		groupUniqArray(${CAP.traces})(TraceId) AS traces
		FROM ${table}
		WHERE Timestamp >= fromUnixTimestamp64Milli({start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({end:Int64})
			AND ${attr("shield360.edge.request_id")} != ''
		GROUP BY actor
		HAVING actor != '' AND (not_found >= 5 OR waf > 0 OR decoys > 0 OR auth_failures >= 5 OR fake_bot > 0)
		ORDER BY decoys * 100 + waf * 10 + not_found + auth_failures DESC
		LIMIT ${MAX_ACTORS}`;
	return { sql, params: { start: window.start.getTime(), end: window.end.getTime() } };
}

const strs = (v: unknown, cap: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x).slice(0, cap) : []);
const n = (v: unknown) => Number(v) || 0;

/** One backstop row as chain counts. */
export function backstopRow(r: Record<string, unknown>): { actor: string; state: ChainState } | null {
	const actor = typeof r.actor === "string" ? r.actor.slice(0, 80) : "";
	if (!actor) return null;
	return {
		actor,
		state: {
			...emptyState(),
			requests: n(r.requests),
			notFound: n(r.not_found),
			authFailures: n(r.auth_failures),
			paths: strs(r.paths, CAP.paths),
			kinds: strs(r.kinds, CAP.kinds),
			wafEvents: n(r.waf),
			wafBlocked: n(r.waf_blocked),
			wafRules: strs(r.waf_rules, CAP.rules),
			wafCategories: strs(r.waf_categories, CAP.categories),
			decoyHits: n(r.decoys),
			fakeBot: n(r.fake_bot) > 0,
			seconds: Array.isArray(r.seconds) ? r.seconds.map(Number).filter(Number.isFinite).slice(0, CAP.seconds) : [],
			firstMs: n(r.first_ms),
			lastMs: n(r.last_ms),
			traces: strs(r.traces, CAP.traces).map(traceIdOf).filter(Boolean),
		},
	};
}

/** The Edge request spans of these traces only: the client of each. */
export function buildTraceActorQuery(table: string, traceIds: string[], now: Date): Built | null {
	const ids = Array.from(new Set(traceIds.map(traceIdOf).filter(Boolean))).slice(0, MAX_TRACES);
	if (!ids.length) return null;
	const sql = `SELECT TraceId AS trace, any(${ACTOR}) AS actor
		FROM ${table}
		WHERE Timestamp >= fromUnixTimestamp64Milli({start:Int64}) AND Timestamp <= fromUnixTimestamp64Milli({end:Int64})
			AND ${attr("shield360.edge.request_id")} != '' AND TraceId IN {traces:Array(String)}
		GROUP BY trace LIMIT ${MAX_TRACES}`;
	return { sql, params: { start: now.getTime() - TRACE_LOOKBACK_MS, end: now.getTime() + 60_000, traces: ids } };
}
