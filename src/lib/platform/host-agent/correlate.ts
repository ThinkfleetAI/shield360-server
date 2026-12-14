import { isAddress, isPublicAddress } from "./model";

export { parseConn } from "./model";

// SHIELD: host agent in the protection triangle — a host detection tied to a
// web process (a shell spawned by a web server, a credential read by its
// child) is joined to the request that triggered it.
//
//   peer   the one public client that reached the web process right before
//          (the agent's 5-tuple join): that is the client.
//   edge   behind Edge the web process only ever sees Edge. The agent names
//          the connections that reached it ("ip:port", the 5-tuple's remote
//          side); Edge records its own end of every upstream connection on
//          the request's span (shield360.edge.upstream.local, the same
//          ip:port), with the request id and the client. The request is the
//          newest one on those connections that started before the
//          detection (an HTTP/1 connection carries one request at a time).
//
// One bounded ClickHouse read per report, only when a detection has
// connections and no public peer. Pure apart from readEdgeRequests.

export const UPSTREAM_LOCAL = "shield360.edge.upstream.local";
/** How far before a detection its request may have started, and the clock skew allowed after. */
export const REQUEST_BEFORE_MS = 120_000;
export const REQUEST_AFTER_MS = 2_000;
export const MAX_CONNS_PER_READ = 200;

const CONN = /^[0-9a-fA-F.:[\]]{3,64}$/;

export type EdgeRequestRow = { time: string; conn: string; rid: string; ip: string; network: string };
export type Correlation = { client: string; via: "peer" | "edge"; edgeRequestId: string | null };
export type Correlatable = { id: string; at: Date; peer: string | null; peerConns?: string[] };

/** The spans read for these connections in the window (labels only). */
export function buildEdgeRequestQuery(table: string, conns: string[], window: { start: Date; end: Date }): { sql: string; params: Record<string, unknown> } {
	return {
		sql: `SELECT toString(Timestamp) AS time, SpanAttributes['${UPSTREAM_LOCAL}'] AS conn, SpanAttributes['shield360.edge.request_id'] AS rid,
			SpanAttributes['shield360.edge.client.ip'] AS ip, SpanAttributes['shield360.edge.client.network'] AS network
			FROM ${table}
			WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)
			AND SpanAttributes['${UPSTREAM_LOCAL}'] IN {conns:Array(String)}
			ORDER BY Timestamp DESC LIMIT 500`,
		params: { start: Math.floor(window.start.getTime() / 1000), end: Math.ceil(window.end.getTime() / 1000), conns: conns.slice(0, MAX_CONNS_PER_READ) },
	};
}

const timeOf = (v: string) => {
	const t = Date.parse(v.includes("T") ? v : `${v.replace(" ", "T").slice(0, 23)}Z`);
	return Number.isFinite(t) ? t : 0;
};
const RID = /^[A-Za-z0-9_-]{8,64}$/;

/** The client of one detection, from its peer or Edge's spans (pure). */
export function correlationOf(d: Correlatable, rows: EdgeRequestRow[]): Correlation | null {
	if (d.peer && isPublicAddress(d.peer)) return { client: d.peer, via: "peer", edgeRequestId: null };
	const conns = d.peerConns ?? [];
	if (!conns.length) return null;
	const at = d.at.getTime();
	let best: { t: number; row: EdgeRequestRow } | null = null;
	for (const r of rows) {
		if (!conns.includes(r.conn)) continue;
		const t = timeOf(r.time);
		if (!t || t > at + REQUEST_AFTER_MS || t < at - REQUEST_BEFORE_MS) continue;
		if (!best || t > best.t) best = { t, row: r };
	}
	if (!best) return null;
	const client = isAddress(best.row.ip) ? best.row.ip : best.row.network;
	if (!client || client.length > 64) return null;
	return { client, via: "edge", edgeRequestId: RID.test(best.row.rid) ? best.row.rid : null };
}

/** The window and connections one read needs for these detections, or null when none needs Edge. */
export function readPlan(ds: Correlatable[]): { conns: string[]; window: { start: Date; end: Date } } | null {
	const need = ds.filter((d) => !(d.peer && isPublicAddress(d.peer)) && d.peerConns?.length);
	if (!need.length) return null;
	const times = need.map((d) => d.at.getTime());
	const conns = Array.from(new Set(need.flatMap((d) => d.peerConns ?? []))).slice(0, MAX_CONNS_PER_READ);
	return { conns, window: { start: new Date(Math.min(...times) - REQUEST_BEFORE_MS), end: new Date(Math.max(...times) + REQUEST_AFTER_MS) } };
}

const shaped = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : "");

/** Edge's request spans for the connections (live). Throws when ClickHouse cannot be read. */
export async function readEdgeRequests(databaseConfigId: string, conns: string[], window: { start: Date; end: Date }): Promise<EdgeRequestRow[]> {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(databaseConfigId);
	const { sql, params } = buildEdgeRequestQuery(scope.table, conns, window);
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: { max_execution_time: 5 } });
	if (err) throw new Error("Edge requests could not be read.");
	return ((Array.isArray(data) ? data : []) as Record<string, unknown>[]).map((r) => ({
		time: shaped(r.time, /^[0-9 :.TZ-]{10,40}$/),
		conn: shaped(r.conn, CONN),
		rid: shaped(r.rid, RID),
		ip: shaped(r.ip, /^[0-9a-fA-F.:]{2,45}$/),
		network: shaped(r.network, /^[0-9a-fA-F.:/]{2,64}$/),
	}));
}

/** Correlates a report's detections: public peers directly, the rest through one read of Edge's spans. */
export async function correlate(databaseConfigId: string, ds: Correlatable[], read: typeof readEdgeRequests = readEdgeRequests): Promise<Map<string, Correlation>> {
	const out = new Map<string, Correlation>();
	const plan = readPlan(ds);
	let rows: EdgeRequestRow[] = [];
	if (plan) rows = await read(databaseConfigId, plan.conns, plan.window).catch(() => []);
	for (const d of ds) {
		const c = correlationOf(d, rows);
		if (c) out.set(d.id, c);
	}
	return out;
}
