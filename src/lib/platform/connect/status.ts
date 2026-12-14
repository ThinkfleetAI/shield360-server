/**
 * SHIELD: Connect an app — the live check: whether anything has arrived yet
 * from the app being connected, signal by signal, in the last day.
 *
 *   traces     a span with the app's service.name
 *   logs       an application log record with it
 *   heartbeat  the SDK's guard heartbeat (sent every few minutes, even when idle)
 *   rasp       runtime protection's report of the app's packages (sent at start)
 *
 * The app name is a bound parameter; the collector table carries the
 * tenant's predicate and the trace and log tables are read on the tenant's
 * own connection. A table that does not exist yet means nothing arrived.
 */
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { readHeartbeats, storedTime } from "@/lib/platform/agents/connection";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { isValidAppName } from "@/lib/security/app-identity";

export const CONNECT_STATUS_WINDOW_MS = 24 * 3_600_000;

export type ConnectStatus = {
	traces: string | null;
	logs: string | null;
	heartbeat: string | null;
	rasp: string | null;
};

/** The queries, built without running them, so their shape is tested on its own. */
export function connectStatusQueries(tenantId: string, since: Date) {
	return {
		traces: `SELECT max(Timestamp) AS last FROM ${OTEL_TABLES.traces}
			WHERE Timestamp >= ${ch(since)} AND ServiceName = {app:String}`,
		logs: `SELECT max(Timestamp) AS last FROM ${OTEL_TABLES.logs}
			WHERE Timestamp >= ${ch(since)} AND ServiceName = {app:String}`,
		rasp: `SELECT max(seen_at) AS last FROM ${COLLECTOR_TABLES.raspComponents}
			WHERE ${tenantPredicate(tenantId)} AND seen_at >= ${ch(since)} AND app = {app:String}`,
	};
}

type Row = { last?: unknown };

/** The latest time in a max() row; an empty table answers the epoch, which is nothing. */
const latest = (rows: Row[]): string | null => storedTime(rows[0]?.last)?.toISOString() ?? null;

/** A failed or missing table is "nothing yet": the live check keeps waiting rather than failing. */
async function soft(read: () => Promise<{ data?: unknown; err?: unknown }>): Promise<Row[]> {
	try {
		const { data, err } = await read();
		return err ? [] : ((data || []) as Row[]);
	} catch {
		return [];
	}
}

export async function readConnectStatus(tenantId: string, app: string, now = new Date()): Promise<ConnectStatus> {
	if (!isValidAppName(app)) throw new Error("The live check was asked for without a valid app.");
	const q = connectStatusQueries(tenantId, new Date(now.getTime() - CONNECT_STATUS_WINDOW_MS));
	const params = { app };
	const [traces, logs, rasp, heartbeats] = await Promise.all([
		soft(() => connectorDataCollector({ query: q.traces, query_params: params }, "query", tenantId)),
		soft(() => connectorDataCollector({ query: q.logs, query_params: params }, "query", tenantId)),
		soft(() => intelligenceDataCollector({ query: q.rasp, query_params: params }, "query", tenantId)),
		readHeartbeats(tenantId, now),
	]);
	return {
		traces: latest(traces),
		logs: latest(logs),
		heartbeat: heartbeats.get(app)?.toISOString() ?? null,
		rasp: latest(rasp),
	};
}
