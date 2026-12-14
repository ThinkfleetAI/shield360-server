import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import type { RedTeamLayer } from "./catalog";

// SHIELD: red team — what the blue team saw of each step. The runner sends
// every step with its own W3C trace id (traceparent), so the layers' records
// of that request carry it:
//
//   Edge        its request span (service shield360-edge) in the data
//               source's otel_traces; answered = Edge refused the request
//               itself; span events are what its WAF reported; a decoy hit
//               (shield360.edge.rule deception.*) is the AI Defense traps
//   RASP        shield360_rasp_events.trace_id, blocked or monitored
//   Defend SDK  shield360_ai_security_events.trace_id (the SDK's AI checks)
//
// Only trace ids we made are read (bound as a parameter), within the run's
// window, always with the tenant's predicate (collector tables) or in the
// tenant's own trace store. Never a payload, a header or a body.

export type Evidence = {
	traceId: string;
	layer: RedTeamLayer;
	blocked: boolean;
	at: string;
	rule: string;
	/** SHIELD: virtual patching — every rule key the layer named for the request: Edge's WAF rule ids, RASP's rule and sink (`rule:<id>` for a sink rule). */
	rules?: string[];
};

export type EvidenceWindow = { start: Date; end: Date };

const MAX_IDS = 2000;
const TRACE_ID = /^[0-9a-f]{32}$/;

export const cleanTraceIds = (ids: string[]) => Array.from(new Set(ids.filter((id) => TRACE_ID.test(id)))).slice(0, MAX_IDS);

const secs = (d: Date) => Math.floor(d.getTime() / 1000);

/** The collector-table queries, built without running them. */
export function collectorEvidenceQueries(tenantId: string) {
	const t = tenantPredicate(tenantId);
	const within = "occurred_at >= toDateTime({start:UInt64}) AND occurred_at <= toDateTime({end:UInt64}) AND trace_id IN {ids:Array(String)}";
	return {
		rasp: `SELECT trace_id, decision, rule, sink, toString(min(occurred_at)) AS at FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${t} AND ${within} GROUP BY trace_id, decision, rule, sink LIMIT 5000`,
		ai: `SELECT trace_id, action, check_name, toString(min(occurred_at)) AS at FROM ${COLLECTOR_TABLES.aiSecurityEvents} FINAL WHERE ${t} AND ${within} GROUP BY trace_id, action, check_name LIMIT 5000`,
	};
}

/** The Edge query over a trace table, built without running it. */
export function edgeEvidenceQuery(table: string) {
	return `SELECT TraceId AS trace_id, SpanAttributes['shield360.edge.answered'] AS answered, SpanAttributes['shield360.edge.rule'] AS rule, arrayStringConcat(Events.Name, ',') AS events,
		arrayStringConcat(arrayMap(a -> a['shield360.edge.rule'], Events.Attributes), ',') AS event_rules,
		arrayStringConcat(arrayFilter(x -> x != '', arrayMap(a -> a['shield360.edge.waf.rules'], Events.Attributes)), ',') AS waf_rules, toString(min(Timestamp)) AS at
		FROM ${table}
		WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND ServiceName = 'shield360-edge' AND TraceId IN {ids:Array(String)}
		GROUP BY trace_id, answered, rule, events, event_rules, waf_rules LIMIT 5000`;
}

/**
 * SHIELD: virtual patching — which services recorded a span of each trace (Edge
 * as shield360-edge, an app as its service.name), so a verification can tell
 * a request a layer saw and let through from one that never reached it.
 */
export function reachQuery(table: string) {
	return `SELECT TraceId AS trace_id, groupUniqArray(20)(ServiceName) AS services FROM ${table}
		WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND TraceId IN {ids:Array(String)}
		GROUP BY trace_id LIMIT 5000`;
}

/** The reach rows as trace id -> services. Pure. */
export function toReach(rows: Record<string, unknown>[]): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const r of rows) {
		const id = typeof r.trace_id === "string" ? r.trace_id : "";
		if (!TRACE_ID.test(id)) continue;
		out[id] = (Array.isArray(r.services) ? r.services : []).filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 200);
	}
	return out;
}

const s = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const BLOCKING_ACTIONS = new Set(["block", "blocked", "deny", "denied", "refuse", "refused", "reject", "rejected"]);

type Row = Record<string, unknown>;

/** Rows from the three sources, as evidence. Pure: tested on its own. */
export function toEvidence(rows: { rasp: Row[]; ai: Row[]; edge: Row[] }): Evidence[] {
	const out: Evidence[] = [];
	for (const r of rows.rasp) out.push({ traceId: s(r.trace_id), layer: "rasp", blocked: s(r.decision) === "blocked", at: s(r.at), rule: s(r.rule), rules: [s(r.rule), s(r.sink)].filter(Boolean) });
	for (const r of rows.ai) out.push({ traceId: s(r.trace_id), layer: "defend_sdk", blocked: BLOCKING_ACTIONS.has(s(r.action).toLowerCase()), at: s(r.at), rule: s(r.check_name) });
	for (const r of rows.edge) {
		const rules = [s(r.rule), ...s(r.event_rules).split(",")].filter(Boolean);
		const waf = s(r.waf_rules)
			.split(",")
			.map((x) => x.trim())
			.filter(Boolean);
		const decoy = rules.some((x) => x.startsWith("deception."));
		const answered = s(r.answered) === "true";
		const reported = answered || decoy || s(r.events).split(",").some(Boolean);
		if (!reported) continue;
		out.push({ traceId: s(r.trace_id), layer: decoy ? "ai_defense" : "edge", blocked: answered, at: s(r.at), rule: rules[0] ?? waf[0] ?? "", rules: Array.from(new Set([...rules, ...waf])) });
	}
	return out.filter((e) => TRACE_ID.test(e.traceId));
}

/** SHIELD: virtual patching — `reach` also reads which services recorded each trace (reachQuery); null when that read failed. */
export type EvidenceReader = (
	databaseConfigId: string,
	traceIds: string[],
	window: EvidenceWindow,
	options?: { reach?: boolean }
) => Promise<{ evidence: Evidence[]; unavailable: string[]; reached?: Record<string, string[]> | null }>;

/** The ClickHouse reader. A source that cannot be read is named in `unavailable`, never guessed. */
export const readEvidence: EvidenceReader = async (databaseConfigId, traceIds, window, options = {}) => {
	const ids = cleanTraceIds(traceIds);
	if (!ids.length) return { evidence: [], unavailable: [] };
	const params = { ids, start: secs(window.start), end: secs(window.end) + 1 };
	const unavailable: string[] = [];
	const [{ intelligenceDataCollector }, { queryScopedTracesSql, traceReadScope }] = await Promise.all([import("@/lib/platform/common"), import("@/lib/platform/traces/clickhouse-read")]);
	const q = collectorEvidenceQueries(databaseConfigId);
	const collector = async (name: string, query: string): Promise<Row[]> => {
		try {
			const { data, err } = await intelligenceDataCollector({ query, query_params: params }, "query", databaseConfigId);
			if (err) throw new Error("read failed");
			return (Array.isArray(data) ? data : []) as Row[];
		} catch {
			unavailable.push(name);
			return [];
		}
	};
	const edge = async (): Promise<Row[]> => {
		try {
			const scope = await traceReadScope(databaseConfigId);
			const { data, err } = await queryScopedTracesSql(edgeEvidenceQuery(scope.table), scope, databaseConfigId, { query_params: params, clickhouse_settings: { max_execution_time: 20 } });
			if (err) throw new Error("read failed");
			return (Array.isArray(data) ? data : []) as Row[];
		} catch {
			unavailable.push("edge");
			return [];
		}
	};
	const reach = async (): Promise<Record<string, string[]> | null> => {
		try {
			const scope = await traceReadScope(databaseConfigId);
			const { data, err } = await queryScopedTracesSql(reachQuery(scope.table), scope, databaseConfigId, { query_params: params, clickhouse_settings: { max_execution_time: 20 } });
			if (err) throw new Error("read failed");
			return toReach((Array.isArray(data) ? data : []) as Row[]);
		} catch {
			return null;
		}
	};
	const [rasp, ai, edgeRows, reached] = await Promise.all([collector("rasp", q.rasp), collector("defend_sdk", q.ai), edge(), options.reach ? reach() : Promise.resolve(undefined)]);
	return { evidence: toEvidence({ rasp, ai, edge: edgeRows }), unavailable, ...(reached !== undefined ? { reached } : {}) };
};
