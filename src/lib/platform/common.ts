import { Pool } from "generic-pool";
import { tagQuery } from "@/lib/platform/clickhouse/caller-tag";
import {
	getDBConfigByIdForBackground,
	getDBConfigByUser,
} from "../db-config";
import createClickhousePool from "./clickhouse/clickhouse-client";
import asaw from "@/utils/asaw";
import getMessage from "@/constants/messages";
import { errorMessage, isQueryLimitError } from "@/lib/platform/clickhouse/errors";
import { consoleLog } from "@/utils/log";
import { applyTelemetryTables } from "@/lib/platform/clickhouse/endpoint";
import {
	ClickHouseClient,
	QueryParams,
	InsertParams,
	ExecParams,
	CommandParams,
} from "@clickhouse/client";
import { OPERATION_TYPE } from "@/types/platform";
import type { OpenPlaitReadParameters } from "./openplait";

export const OTEL_TRACES_TABLE_NAME = "otel_traces";
export const OTEL_LOGS_TABLE_NAME = "otel_logs";
export const OTEL_GPUS_TABLE_NAME = "otel_metrics_gauge";
export const OTEL_METRICS_GAUGE_TABLE_NAME = "otel_metrics_gauge";
export const OTEL_METRICS_SUM_TABLE_NAME = "otel_metrics_sum";
export const OTEL_METRICS_HISTOGRAM_TABLE_NAME = "otel_metrics_histogram";
export const OTEL_METRICS_SUMMARY_TABLE_NAME = "otel_metrics_summary";
export const OTEL_METRICS_EXPONENTIAL_HISTOGRAM_TABLE_NAME =
	"otel_metrics_exponential_histogram";

export type TimeLimit = {
	start: Date | string;
	end: Date | string;
	type: string;
};

export interface MetricParams {
	timeLimit: TimeLimit;
	offset?: number;
	/**
	 * SHIELD: continue a newest-first list after this row instead of skipping
	 * `offset` rows (request/list-page.ts). Ignored by any other order.
	 */
	cursor?: { ts: string; spanId: string } | null;
	/** SHIELD: log stream — continue a log list strictly before or after this line (logs/stream.ts). */
	logCursor?: import("@/lib/platform/logs/stream").LogStreamPosition | null;
	/** SHIELD: log stream — which way `logCursor` continues; older unless newer. */
	logDirection?: import("@/lib/platform/logs/stream").LogStreamDirection;
	limit?: number;
	selectedConfig?: any;
	sorting?: any;
	operationType?: OPERATION_TYPE;
	statusCode?: string[];
	/**
	 * Explicit telemetry source id (e.g. a dashboard widget's bound `sourceId`).
	 * When set, read facades resolve metadata against this source instead of the
	 * project's default routing, so the query builder sees the fields that the
	 * widget's actual source can serve.
	 */
	sourceId?: string;
	/** Explicit project ClickHouse configuration selected by the request. */
	databaseConfigId?: string;
	environment?: string;
	/**
	 * SHIELD: the zone time buckets and their labels are made in (the reader's
	 * display zone, as the request sent it), so a chart's axis reads the same
	 * hours as the lists beside it. Anything but a known IANA zone means UTC.
	 */
	timezone?: string;
	/**
	 * SHIELD: the route's request signal. When the browser gives up on a read
	 * (Cancel, a reload, a tab change) the HTTP connection to ClickHouse is
	 * closed with it, and the server profile's
	 * cancel_http_readonly_queries_on_client_close stops the query instead of
	 * finishing it for nobody. Before this, every abandoned 30-day read ran to
	 * the 60 s cap and queued behind the next attempt.
	 */
	signal?: AbortSignal;
}

export type GPU_TYPE_KEY =
	| "utilization"
	| "enc.utilization"
	| "dec.utilization"
	| "temperature"
	| "fan_speed"
	| "memory.available"
	| "memory.total"
	| "memory.used"
	| "memory.free"
	| "power.draw"
	| "power.limit";

export interface GPUMetricParams extends MetricParams { }

export type DataCollectorType = { err?: unknown; data?: unknown };
type CollectorParams = Partial<
	QueryParams &
		InsertParams &
		ExecParams &
		CommandParams & { enable_readonly?: boolean }
>;
type CollectorQueryType = "query" | "command" | "insert" | "exec" | "ping";
// SHIELD: "direct-read" is the direct client for reads only (trace and widget
// SQL); with "openplait" it runs on the tenant's SELECT-only login when one is
// on (lib/tenancy/read-credentials.ts). "direct" keeps the tenant login.
type ReadPath = "openplait" | "direct" | "direct-read";

/**
 * Reading a table the exporter has not created yet is an empty result.
 *
 * The `otel_*` tables appear on the first span written, so a tenant with no
 * telemetry has none and every read of them is legitimately empty. Answering
 * that here covers every caller, which matters because there are dozens and
 * each one forgetting shows the customer a raw ClickHouse error on a page that
 * should simply be blank.
 *
 * Narrow on purpose: only the telemetry tables. Every other table comes from a
 * migration, and one of those missing means the schema is incomplete — a real
 * fault that has to keep surfacing.
 */
async function emptyIfTelemetryTableMissing(
	result: DataCollectorType
): Promise<DataCollectorType> {
	if (!result?.err) return result;
	const { isMissingTelemetryTable } = await import("@/lib/platform/clickhouse/errors");
	return isMissingTelemetryTable(result.err) ? { err: null, data: [] } : result;
}

/**
 * The data-source config named by `dbConfigId` is always loaded as the
 * signed-in person when there is one: user- and project-scoped, so a request
 * can only ever reach a data source its caller may see. A request with no
 * session — an ingest entrance, a cron — loads it by id. There is no third
 * way, and there must not be: a tenant's telemetry lives in the tenant's own
 * database, so no read ever has to borrow another organisation's config.
 */
async function collectClickHouseData(
	params: CollectorParams,
	clientQueryType: CollectorQueryType,
	dbConfigId: string | undefined,
	readPath: ReadPath
): Promise<DataCollectorType> {
	let result = await collectClickHouseDataInner(params, clientQueryType, dbConfigId, readPath);
	// SHIELD: a database the span-environment migration has not reached reads
	// the environment from the attribute map instead (otlp/environment-column.ts).
	if (result?.err && clientQueryType === "query") {
		const environmentColumn = await import("@/lib/platform/otlp/environment-column");
		if (
			environmentColumn.usesSpanEnvironmentColumn(params.query) &&
			environmentColumn.isMissingSpanEnvironmentColumn(result.err)
		) {
			result = await collectClickHouseDataInner(
				{ ...params, query: environmentColumn.withSpanEnvironmentFromMap(params.query) },
				clientQueryType,
				dbConfigId,
				readPath
			);
		}
	}
	// A read of a telemetry table nobody has written yet is empty. A write
	// into one that does not exist is not "empty", it is a lost batch, and
	// the writer has to hear about it.
	if (clientQueryType === "insert") return result;
	return friendlyIfQueryLimit(await emptyIfTelemetryTableMissing(result));
}

/**
 * SHIELD: a read refused by a per-query cap (rows, bytes, time, memory) comes
 * back as a sentence a person can act on, never the engine's own error text.
 * What ClickHouse said is logged here for whoever looks into it.
 */
function friendlyIfQueryLimit(result: DataCollectorType): DataCollectorType {
	if (!result?.err || !isQueryLimitError(result.err)) return result;
	consoleLog(`ClickHouse read refused by a per-query cap: ${errorMessage(result.err).slice(0, 300)}`);
	return { ...result, err: getMessage().QUERY_RANGE_TOO_LARGE, data: [] };
}

async function collectClickHouseDataInner(
	{
		query,
		format = "JSONEachRow",
		table,
		values,
		clickhouse_settings,
		enable_readonly,
		// SHIELD: bound values and cancellation reach both read paths.
		query_params,
		abort_signal,
	}: CollectorParams,
	clientQueryType: CollectorQueryType,
	dbConfigId: string | undefined,
	readPath: ReadPath
): Promise<DataCollectorType> {
	let err, dbConfig;
	if (dbConfigId) {
		[err, dbConfig] = await asaw(getDBConfigByIdForBackground({ id: dbConfigId }));
	} else {
		[err, dbConfig] = await asaw(getDBConfigByUser(true));
	}

	if (err) return { err, data: [] };
	// A lookup that finds nothing is not an error to the loader, so it came
	// back as null — and null was handed to the pool, which read `.username`
	// off it. That was the "Cannot read properties of null" on the Telemetry
	// page. A data source the caller cannot see is an empty answer, said so.
	if (!dbConfig) return { err: getMessage().DATABASE_CONFIG_NOT_FOUND, data: [] };
	// SHIELD: a read goes to the config's own telemetry tables when they are
	// not the defaults (lib/platform/clickhouse/endpoint.ts).
	if (clientQueryType === "query" && query) query = applyTelemetryTables(query, dbConfig);
	// SHIELD: performance — the read names its caller in query_log (clickhouse/caller-tag.ts).
	if (clientQueryType === "query" && query) query = tagQuery(query);
	// SHIELD: reads connect as the tenant's SELECT-only login when it has one.
	if (clientQueryType === "query" && readPath !== "direct") {
		const { readerConfigFor } = await import("@/lib/tenancy/read-credentials");
		dbConfig = await readerConfigFor(dbConfig);
	}
	let clickhousePool: Pool<ClickHouseClient> | undefined;
	let client: ClickHouseClient | undefined;

	try {
		if (clientQueryType === "query" && readPath === "openplait") {
			if (!query) return { err: "No query specified!" };
			const { executeOpenPlaitRead } = await import("./openplait");
			// Not through `asaw`: it reduces a rejection to `error.toString()`,
			// which for the AdapterError OpenPlait throws is the bare wrapper
			// — "AdapterError: ClickHouse query execution failed." — with the
			// cause discarded. What ClickHouse actually said (which table was
			// missing, which limit was hit) lives in that cause, and both the
			// missing-table guard below and the person reading the error need
			// it. `errorMessage` keeps the string shape every caller expects
			// while carrying the whole chain.
			try {
				const rows = await executeOpenPlaitRead({
					query,
					dbConfig,
					...(query_params ? { parameters: query_params as OpenPlaitReadParameters } : {}),
					...(abort_signal ? { abortSignal: abort_signal } : {}),
				});
				return { err: null, data: rows || [] };
			} catch (error) {
				return { err: errorMessage(error), data: [] };
			}
		}

		clickhousePool = createClickhousePool(dbConfig);
		const [err, clientClick] = await asaw(clickhousePool.acquire());

		if (err) {
			return { err, data: [] };
		}
		client = clientClick;
		if (!client)
			return { err: "Clickhouse client is not available!", data: [] };
		let respErr;
		let result;

		if (clientQueryType === "query") {
			if (!query) return { err: "No query specified!" };
			const querySettings = {
				...(enable_readonly ? { readonly: "1" } : {}),
				...(clickhouse_settings || {}),
			};
			[respErr, result] = await asaw(
				client.query({
					query,
					format,
					...(query_params ? { query_params } : {}),
					...(abort_signal ? { abort_signal } : {}),
					...(Object.keys(querySettings).length
						? { clickhouse_settings: querySettings }
						: {}),
				} as QueryParams)
			);
			if (!respErr && result) {
				const [jsonErr, rows] = await asaw((result as any).json());
				return { err: jsonErr, data: rows || [] };
			}
		} else if (clientQueryType === "insert") {
			if (!table || !values) return { err: "No table specified!" };
			const insertParams: Record<string, unknown> = {
				table,
				values,
				format,
			};
			if (clickhouse_settings) {
				insertParams.clickhouse_settings = clickhouse_settings;
			}
			[respErr, result] = await asaw(
				client.insert(insertParams as any)
			);

			if (!respErr) {
				return { data: result };
			}
		} else if (clientQueryType === "exec") {
			if (!query) return { err: "No query specified!" };
			// SHIELD: bound values and settings (mutations_sync) when a caller gives them.
			[respErr, result] = await asaw(
				client.exec({
					query,
					...(query_params ? { query_params } : {}),
					...(clickhouse_settings ? { clickhouse_settings } : {}),
				} as Parameters<ClickHouseClient["exec"]>[0])
			);

			if (!respErr) {
				// SHIELD: exec hands back an open response stream. Left unread, its
				// socket stays busy until the server closes it, and the client logs
				// "socket was closed or ended before the response was fully read"
				// for every one. Drain it (not destroy: that can abort a write still
				// running) and return the result without the stream; callers only
				// read query_id.
				const { stream, ...rest } = result as {
					stream?: AsyncIterable<unknown>;
				} & Record<string, unknown>;
				if (stream) {
					for await (const _ of stream) {
						// discard
					}
				}
				return { data: rest };
			}
		} else if (clientQueryType === "ping") {
			[respErr, result] = await asaw(client.query({
				query: "SELECT 1",
			}));

			return { err: respErr, data: !!result };
		} else if (clientQueryType === "command") {
			if (!query) return { err: "No query specified!" };
			[respErr, result] = await asaw(
				client.command({
					query,
				})
			);

			if (result?.query_id) {
				return { data: "Query executed successfully!" };
			}
		}

		return { err: respErr || "Unable to process the information" };
	} catch (error: any) {
		return { err: `ClickHouse Query Error: ${error.message}`, data: [] };
	} finally {
		if (clickhousePool && client) clickhousePool?.release(client);
	}
}

/**
 * Shared read boundary for product telemetry. Every traces/logs/metrics read,
 * including the built-in ClickHouse source, must enter ClickHouse through
 * OpenPlait here. Mutations retain the native ClickHouse client.
 */
export async function dataCollector(
	params: CollectorParams,
	clientQueryType: CollectorQueryType = "query",
	dbConfigId?: string
): Promise<DataCollectorType> {
	return collectClickHouseData(
		params,
		clientQueryType,
		dbConfigId,
		"openplait"
	);
}

/**
 * Connector adapter reads that need full `otel_traces` rows (trace trees,
 * span lookup, session expansion). These bypass OpenPlait native SQL so the
 * ClickHouse datasource adapter resolves the configured database table directly.
 */
export async function connectorDataCollector(
	params: CollectorParams,
	clientQueryType: CollectorQueryType = "query",
	dbConfigId?: string
): Promise<DataCollectorType> {
	return collectClickHouseData(params, clientQueryType, dbConfigId, "direct");
}

/**
 * SHIELD: a read on the direct client that may run on the tenant's
 * SELECT-only login: trace reads and dashboard SQL (queryConnectorTraces).
 * Only ever "query"; writes go through connectorDataCollector.
 */
export async function connectorReadDataCollector(
	params: CollectorParams,
	clientQueryType: "query" = "query",
	dbConfigId?: string
): Promise<DataCollectorType> {
	return collectClickHouseData(params, clientQueryType, dbConfigId, "direct-read");
}

/**
 * Deliberate exception for Shield360's internal intelligence/materialization
 * layer. These queries read and write Shield360-owned ClickHouse state directly;
 * they are not datasource signal reads and must not pass through OpenPlait.
 */
export async function intelligenceDataCollector(
	params: CollectorParams,
	clientQueryType: CollectorQueryType = "query",
	dbConfigId?: string
): Promise<DataCollectorType> {
	return collectClickHouseData(params, clientQueryType, dbConfigId, "direct");
}
