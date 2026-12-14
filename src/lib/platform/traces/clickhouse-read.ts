import { connectorDataCollector, type DataCollectorType } from "../common";
import {
	queryConnectorTraces,
	resolveTracesTableRef,
	type TraceReadOptions,
} from "@/lib/platform/connectors/datasource/clickhouse/direct-read";
export { scopeLegacyOtelTracesSql } from "./sql-scope";

// Where a trace read goes.
//
// Every data source has its own `otel_traces`: the platform's is written by
// the bundled collector, a hosted tenant's by the platform itself
// (lib/platform/otlp), a self-hosted one by whatever exporter the customer
// points at it. The database is the tenant boundary, so a read is scoped by
// the connection it runs on and needs no predicate to keep it to one tenant.
//
// It used to be otherwise: hosted tenants' SDK spans could only reach the
// platform's table, and were read back from it through a WHERE on collector
// ids with the platform's own credentials. That path is gone, and with it the
// only reason a read ever borrowed another organisation's config.

export type TraceReadScope = {
	table: string;
	where: string;
};

/** Qualified `database.otel_traces` for the traces signal ClickHouse binding. */
export async function tracesTableRef(databaseConfigId?: string): Promise<string> {
	return resolveTracesTableRef(databaseConfigId);
}

/** The physical traces table for a data source, with nothing to add to WHERE. */
export async function traceReadScope(databaseConfigId?: string): Promise<TraceReadScope> {
	return { table: await tracesTableRef(databaseConfigId), where: "1 = 1" };
}

export function scopedWhere(scope: TraceReadScope, where?: string): string {
	const parts = [scope.where, where].filter(Boolean).map((part) => `(${part})`);
	return parts.length ? parts.join(" AND ") : "1 = 1";
}

/** Run trace-table SQL on the direct ClickHouse client (bypasses OpenPlait). */
export async function queryTracesSql(
	query: string,
	databaseConfigId?: string
): Promise<DataCollectorType> {
	return queryConnectorTraces(query, databaseConfigId);
}

/**
 * Run SQL that was built against `scope.table`, as the caller, on the data
 * source the caller resolved. Kept as the one entry for scoped trace reads so
 * the callers that build SQL with `traceReadScope` have a matching way to run
 * it.
 */
export async function queryScopedTracesSql(
	query: string,
	_scope: TraceReadScope,
	databaseConfigId?: string,
	// SHIELD: settings, bound parameters and cancellation for reads of
	// caller-influenced SQL (dashboard widgets).
	options?: TraceReadOptions
): Promise<DataCollectorType> {
	return queryConnectorTraces(query, databaseConfigId, options);
}

/** Convenience for intelligence/cron callers that need traces routing first. */
export async function queryTracesSqlForProject(
	query: string,
	options?: {
		environment?: string | null;
		projectId?: string | null;
		dbConfigId?: string;
	}
): Promise<DataCollectorType> {
	const { resolveCodingAgentsClickHouseDbConfigId } = await import(
		"@/lib/platform/coding-agents/source"
	);
	const routed =
		await resolveCodingAgentsClickHouseDbConfigId({
			environment: options?.environment,
			projectId: options?.projectId,
			dbConfigId: options?.dbConfigId,
		});
	return connectorDataCollector({ query }, "query", routed || options?.dbConfigId);
}
