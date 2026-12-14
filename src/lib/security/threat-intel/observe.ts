import { consoleLog } from "@/utils/log";
import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import type { Observation } from "./match";
import { THREAT_INTEL_LIMITS as L } from "./shared";

// SHIELD: threat intel — what is matched: small aggregates of the
// environment's own recent data, never raw rows. Each read covers the last
// matchWindowMinutes and returns at most matchValues distinct values, busiest
// first (prod ClickHouse is small: a grouped read over minutes, not a scan):
//
//   Edge requests   client addresses (where the instance reports them in
//                   full), else their /24 or /48 network; the requested host
//   egress          destinations of OpenShell sandboxes and of AI agents'
//                   actions (detection signals with a domain dimension),
//                   read through the detection reader, which enforces each
//                   signal's tenancy
//
// File hashes are not matched: no scan Shield360 receives reports a file's
// hash (code scans send a fingerprint of the finding). Hash indicators are
// still kept for lookups and playbooks.

type Built = { sql: string; params: Record<string, unknown> };

const sa = (key: string) => `SpanAttributes['${key}']`;

// SHIELD: threat intel outcome-first — in the same grouped read, one app the
// requests went to and how many Edge answered itself (blocked or challenged).
const EDGE_APP = `if(${sa("shield360.rasp.app")} != '', ${sa("shield360.rasp.app")}, ${sa("server.address")})`;
const EDGE_CONTEXT = `, anyIf(${EDGE_APP}, ${EDGE_APP} != '') AS app, countIf(${sa("shield360.edge.answered")} = 'true') AS answered`;

/** The Edge request aggregates for a window. Pure. */
export function buildEdgeObservationQueries(table: string, start: Date, end: Date, limit: number = L.matchValues): { clients: Built; hosts: Built } {
	const params = { start: Math.floor(start.getTime() / 1000), end: Math.ceil(end.getTime() / 1000), service: EDGE_SERVICE, limit };
	const where = [
		"Timestamp >= toDateTime64({start:UInt64}, 9)",
		"Timestamp <= toDateTime64({end:UInt64}, 9)",
		"ServiceName = {service:String}",
		"SpanKind IN ('Server', 'SPAN_KIND_SERVER')",
	].join(" AND ");
	return {
		clients: {
			sql: `SELECT ${sa("shield360.edge.client.ip")} AS ip, ${sa("shield360.edge.client.network")} AS network, count() AS n, toUnixTimestamp64Milli(max(Timestamp)) AS last_ms${EDGE_CONTEXT} FROM ${table} WHERE ${where} AND (ip != '' OR network != '') GROUP BY ip, network ORDER BY n DESC LIMIT {limit:UInt32}`,
			params,
		},
		hosts: {
			sql: `SELECT ${sa("server.address")} AS host, count() AS n, toUnixTimestamp64Milli(max(Timestamp)) AS last_ms${EDGE_CONTEXT} FROM ${table} WHERE ${where} AND host != '' GROUP BY host ORDER BY n DESC LIMIT {limit:UInt32}`,
			params: { ...params, limit: Math.min(limit, 500) },
		},
	};
}

const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const when = (v: unknown, fallback: Date) => {
	const ms = num(v);
	return ms > 0 ? new Date(ms) : fallback;
};

/** Rows of the Edge reads as observations. Pure. */
export function edgeObservations(clients: Record<string, unknown>[], hosts: Record<string, unknown>[], end: Date): Observation[] {
	const out: Observation[] = [];
	// SHIELD: threat intel outcome-first — the app involved and how many Edge answered itself, when the row says.
	const context = (r: Record<string, unknown>) => {
		const app = str(r.app).slice(0, 200);
		return { ...(app ? { involved: app, involvedKind: "app" as const } : {}), ...(r.answered !== undefined ? { blocked: num(r.answered) } : {}) };
	};
	for (const r of clients) {
		const ip = str(r.ip);
		const network = str(r.network);
		const count = num(r.n);
		const lastAt = when(r.last_ms, end);
		if (ip) out.push({ field: "edge_client", value: ip, count, lastAt, ...context(r) });
		else if (network) out.push({ field: "edge_network", value: network, count, lastAt, ...context(r) });
	}
	for (const r of hosts) {
		const host = str(r.host);
		if (host) out.push({ field: "edge_host", value: host, count: num(r.n), lastAt: when(r.last_ms, end), ...context(r) });
	}
	return out;
}

export type ObservationReader = (databaseConfigId: string, start: Date, end: Date) => Promise<Observation[]>;

async function readEdge(databaseConfigId: string, start: Date, end: Date): Promise<Observation[]> {
	const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(databaseConfigId);
	const q = buildEdgeObservationQueries(scope.table, start, end);
	const run = async (b: Built) => {
		const { data, err } = await queryScopedTracesSql(b.sql, scope, databaseConfigId, { query_params: b.params, clickhouse_settings: { max_execution_time: 15 } });
		if (err) throw new Error("edge read failed");
		return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
	};
	const [clients, hosts] = await Promise.all([run(q.clients), run(q.hosts)]);
	return edgeObservations(clients, hosts, end);
}

/** Detection signals whose domain dimension is a destination something in the environment reached. */
export const EGRESS_SIGNALS = ["openshell_decisions", "agent_actions"] as const;

/** SHIELD: threat intel outcome-first — the field each egress signal records a block in. */
const EGRESS_BLOCKED_FIELD: Record<(typeof EGRESS_SIGNALS)[number], string> = { openshell_decisions: "decision", agent_actions: "policy_decision" };

/** An egress row as an observation: the agent (else the computer) that reached it, and how many were blocked. Pure. */
export function egressObservation(r: Record<string, unknown>, end: Date): Observation | null {
	const value = str(r.val);
	if (!value) return null;
	const agent = str(r.agent).slice(0, 200);
	const machine = str(r.machine).slice(0, 200);
	const involved = agent ? { involved: agent, involvedKind: "agent" as const } : machine ? { involved: machine, involvedKind: "computer" as const } : {};
	return { field: "egress_domain", value, count: num(r.n), lastAt: when(r.last_ms, end), ...involved, ...(r.blocked !== undefined ? { blocked: num(r.blocked) } : {}) };
}

async function readEgress(databaseConfigId: string, start: Date, end: Date): Promise<Observation[]> {
	const { signalByKey } = await import("@/lib/platform/detections/signals");
	const { distinctValuesQuery } = await import("@/lib/platform/detections/query");
	const { liveReader } = await import("@/lib/platform/detections/run");
	const out: Observation[] = [];
	for (const key of EGRESS_SIGNALS) {
		const signal = signalByKey(key);
		if (!signal || !signal.dimensions.domain) continue;
		try {
			const sql = distinctValuesQuery(signal, "domain", { tenantId: databaseConfigId }, start, end, L.matchValues, { agent: true, machine: true, blockedField: EGRESS_BLOCKED_FIELD[key] });
			const rows = await liveReader.query(sql, signal, databaseConfigId);
			for (const r of rows) {
				const o = egressObservation(r, end);
				if (o) out.push(o);
			}
		} catch (err) {
			// A table the environment does not have (no sandboxes, no agents) is no match, not a failure.
			const { isMissingTable } = await import("@/lib/platform/detections/evaluate");
			if (!isMissingTable(err)) consoleLog(`Threat intel: egress read ${key} failed: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`);
		}
	}
	return out;
}

/** Every observation of the window; a source that cannot be read is left out, never fatal. */
export const liveObservations: ObservationReader = async (databaseConfigId, start, end) => {
	const parts = await Promise.allSettled([readEdge(databaseConfigId, start, end), readEgress(databaseConfigId, start, end)]);
	return parts.flatMap((p) => (p.status === "fulfilled" ? p.value : []));
};
