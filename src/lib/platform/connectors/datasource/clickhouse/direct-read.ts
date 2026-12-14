import type { ClickHouseSettings } from "@clickhouse/client";
import asaw from "@/utils/asaw";
import { getDBConfigByIdForBackground } from "@/lib/db-config";
import { connectorReadDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { qualifiedTracesTable } from "./sql";

/** SHIELD: extra read options for a trace query on the direct client. */
export type TraceReadOptions = {
	clickhouse_settings?: ClickHouseSettings;
	query_params?: Record<string, unknown>;
	abort_signal?: AbortSignal;
};

/** Resolve the configured traces table reference for connector tree reads. */
export async function resolveTracesTableRef(
	dbConfigId?: string
): Promise<string> {
	if (!dbConfigId) return qualifiedTracesTable();
	const [err, cfg] = await asaw(getDBConfigByIdForBackground({ id: dbConfigId }));
	if (err || !cfg) return qualifiedTracesTable();
	return qualifiedTracesTable(cfg.database, cfg.tracesTable);
}

/**
 * Run a connector-owned full-row trace read on the direct ClickHouse client.
 *
 * A self-hosted ClickHouse that has never been written to has no `otel_traces`
 * — the exporter creates it on first write — and reading it then is an empty
 * result, not a failure. That is answered here rather than at each caller
 * because every trace read in the adapter comes through this one function,
 * and the alternative was twenty-one call sites each remembering on their
 * own. One of them did not, which is how a signed-up tenant was shown a
 * ClickHouse error on the Telemetry page.
 */
export async function queryConnectorTraces(
	query: string,
	dbConfigId?: string,
	options?: TraceReadOptions
) {
	// SHIELD: a read, so it may use the tenant's SELECT-only login.
	const result = await connectorReadDataCollector({ query, ...(options || {}) }, "query", dbConfigId);

	if (result?.err && isMissingTable(result.err)) {
		return { ...result, err: null, data: [] };
	}

	return result;
}
