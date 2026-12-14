import getMessage from "@/constants/messages";
import { connectorReadDataCollector } from "@/lib/platform/common";
import { importableTable } from "./classify";
import { LIMITS, isIdentifier } from "./types";

// SHIELD: agent data gateway — the connected database, reached only through
// the environment's existing data-source connection (connectorReadDataCollector:
// the tenant's own ClickHouse database, on its SELECT-only login where one is
// set up). Nothing here runs on its own: the schema is read when an
// administrator asks to import, and data when a governed query is made.
//
// Every statement is read-only twice over: the read login (where enabled) can
// only SELECT, and readonly=1 makes ClickHouse refuse anything else and any
// change to the limits set with it.

export function governedReadSettings() {
	return {
		readonly: "1",
		max_execution_time: LIMITS.queryTimeoutSeconds,
		max_rows_to_read: "50000000",
		read_overflow_mode: "throw",
		max_result_rows: "5000",
		result_overflow_mode: "throw",
		max_memory_usage: "1000000000",
		cancel_http_readonly_queries_on_client_close: 1,
	} as Record<string, unknown>;
}

export class SourceReadError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SourceReadError";
	}
}

async function read(tenantId: string, query: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> {
	const { data, err } = await connectorReadDataCollector(
		{ query, query_params: params, clickhouse_settings: governedReadSettings() as never },
		"query",
		tenantId
	);
	if (err) throw new SourceReadError(typeof err === "string" ? err : err instanceof Error ? err.message : getMessage().DATA_GATEWAY_REASON_SOURCE_UNREADABLE);
	return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

export type SourceTable = { name: string; rows: number; columns: number };

/** The tables of the environment's database an administrator may import. */
export async function listSourceTables(tenantId: string): Promise<SourceTable[]> {
	const rows = await read(
		tenantId,
		`SELECT t.name AS name, t.engine AS engine, toUInt64(ifNull(t.total_rows, 0)) AS rows, count(c.name) AS columns
		FROM system.tables AS t LEFT JOIN system.columns AS c ON c.database = t.database AND c.table = t.name
		WHERE t.database = currentDatabase() AND NOT t.is_temporary
		GROUP BY t.name, t.engine, t.total_rows ORDER BY t.name LIMIT 500`
	);
	return rows
		.map((r) => ({ name: String(r.name ?? ""), engine: String(r.engine ?? ""), rows: Number(r.rows ?? 0), columns: Number(r.columns ?? 0) }))
		.filter((t) => isIdentifier(t.name) && importableTable(t.name, t.engine))
		.map(({ name, rows, columns }) => ({ name, rows, columns }));
}

/** The columns of the named tables, as the database reports them. Names are bound, never spliced. */
export async function describeSourceTables(tenantId: string, tables: string[]): Promise<{ tableName: string; columns: { name: string; type: string }[] }[]> {
	const wanted = tables.filter((t) => isIdentifier(t) && importableTable(t)).slice(0, LIMITS.tablesPerDictionary);
	if (!wanted.length) return [];
	const rows = await read(
		tenantId,
		`SELECT table, name, type FROM system.columns
		WHERE database = currentDatabase() AND table IN {tables:Array(String)}
		ORDER BY table, position LIMIT 20000`,
		{ tables: wanted }
	);
	const byTable = new Map<string, { name: string; type: string }[]>();
	for (const r of rows) {
		const table = String(r.table ?? "");
		if (!byTable.has(table)) byTable.set(table, []);
		byTable.get(table)!.push({ name: String(r.name ?? ""), type: String(r.type ?? "") });
	}
	return wanted.filter((t) => byTable.has(t)).map((t) => ({ tableName: t, columns: byTable.get(t)! }));
}

/** Runs a planned governed query (query.ts): fixed SQL text, values bound as parameters. */
export async function runPlannedQuery(tenantId: string, sql: string, params: Record<string, unknown>): Promise<Record<string, unknown>[]> {
	return read(tenantId, sql, params);
}
