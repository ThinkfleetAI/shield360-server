import createClickhousePool from "@/lib/platform/clickhouse/clickhouse-client";
import { applyTelemetryTables } from "@/lib/platform/clickhouse/endpoint";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { connectorDataCollector } from "@/lib/platform/common";
import { getDBConfigByIdForBackground } from "@/lib/db-config";
import { BudgetExceeded, MissingTable, isOverload, type ReadOptions, type TenantIO } from "@/lib/behavior/io";

export { BudgetExceeded, MissingTable, isOverload, type TenantIO };

// SHIELD: behavior engine — how the scheduled job reaches one tenant's
// ClickHouse database (one database per project environment).
//
// Reads connect as the tenant's background login when it has one (its own
// settings profile and quota, so the job never competes with ingest or the
// Telemetry pages: lib/tenancy/background-credentials.ts), otherwise as its
// SELECT-only reader login. Every read is readonly, stopped on the server
// after BEHAVIOR_READ_LIMITS.queryTimeoutSeconds, and refused by the server
// when it would read more than maxRowsToRead rows (read_overflow_mode=throw:
// a partial answer would be a wrong rate). Each run of a tenant has a query
// budget; past it, reads throw BudgetExceeded and the tenant is skipped for
// this run. Collector tables are shared by tenants on a connection and are
// refused without this tenant's predicate.
//
// Writes are the engine's own small rows (the series and templates), inserted
// on the tenant's login like every other platform write.

export const BEHAVIOR_READ_LIMITS = {
	queryTimeoutSeconds: 15,
	maxRowsToRead: 50_000_000,
	/** Reads one tenant's run may make. */
	queriesPerTenant: 12,
} as const;

type Row = Record<string, unknown>;

export function rowsSettings(maxRowsToRead: number = BEHAVIOR_READ_LIMITS.maxRowsToRead) {
	return {
		readonly: "1",
		max_execution_time: BEHAVIOR_READ_LIMITS.queryTimeoutSeconds,
		max_rows_to_read: String(maxRowsToRead),
		read_overflow_mode: "throw",
	} as const;
}

/** The live IO for one tenant. `signal` stops reads when the run gives up on it. */
// SHIELD: behavior learning — `settings` lets the traffic learner hold its reads to its own, tighter limits (traffic/sql.ts READ_SETTINGS).
export async function liveTenantIO(
	tenantId: string,
	signal: AbortSignal,
	budget: number = BEHAVIOR_READ_LIMITS.queriesPerTenant,
	settings: Record<string, string | number> = rowsSettings()
): Promise<TenantIO> {
	const config = await getDBConfigByIdForBackground({ id: tenantId });
	if (!config) throw new Error("DATABASE_CONFIG_NOT_FOUND");
	const { backgroundConfigFor } = await import("@/lib/tenancy/background-credentials");
	let login = await backgroundConfigFor(config);
	if (!login) {
		const { readerConfigFor } = await import("@/lib/tenancy/read-credentials");
		login = await readerConfigFor(config);
	}
	const readLogin = login;
	let made = 0;

	const run = async (query: string, params?: Record<string, unknown>, options: ReadOptions = {}): Promise<Row[]> => {
		if (made >= budget) throw new BudgetExceeded();
		made++;
		signal.throwIfAborted();
		const pool = createClickhousePool(readLogin);
		const client = await pool.acquire();
		try {
			const result = await client.query({
				query: applyTelemetryTables(query, config),
				format: "JSONEachRow",
				...(params ? { query_params: params } : {}),
				clickhouse_settings: settings as unknown as Record<string, string>,
				abort_signal: signal,
			});
			const rows = (await result.json()) as unknown;
			return Array.isArray(rows) ? (rows as Row[]) : [];
		} catch (err) {
			if (isMissingTable(err)) {
				if (options.missingTable === "throw") throw new MissingTable();
				return [];
			}
			// The kind only: a driver message can carry a host or the query.
			if (isOverload(err)) throw new Error(`overload: ${(err as Error).message.match(/[A-Z_]{6,}/)?.[0] ?? "limit"}`);
			throw new Error(signal.aborted ? "aborted" : "ClickHouse read failed");
		} finally {
			pool.release(client);
		}
	};

	return {
		read: run,
		readCollector: async (query, params, options) => {
			if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
			return run(query, params, options);
		},
		async insert(table, rows) {
			if (!rows.length) return "ok";
			const { err } = await connectorDataCollector({ table, values: rows, format: "JSONEachRow" }, "insert", tenantId);
			if (!err) return "ok";
			if (isMissingTable(err)) return "missing";
			throw new Error("ClickHouse write failed");
		},
		queries: () => made,
	};
}
