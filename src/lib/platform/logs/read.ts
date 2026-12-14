/**
 * Logs read facade — choke point for Telemetry logs list/detail/summary.
 *
 * Every source resolves through the shared signal facade and executes the
 * DataSourceAdapter contract (including built-in ClickHouse).
 */

import type { MetricParams } from "@/lib/platform/common";
// SHIELD: system logs — the source filter offers every source.
import { LOG_SOURCES } from "@/lib/platform/logs/filters";
import type { LogContextAnchor, LogContextLine } from "@/lib/platform/logs/context";
import { metricParamsToShield360Query } from "@/lib/platform/connectors/datasource/clickhouse/query-map";
import { denormalizeLogToClickHouseRow } from "@/lib/platform/connectors/datasource/clickhouse/normalize";
import {
	facadeErrorMessage,
	resolveSignalReadContext,
	rethrowIfSourceFailure,
} from "@/lib/platform/connectors/datasource/facade";

export async function getLogs(params: MetricParams) {
	const { adapter } = await resolveSignalReadContext("logs", params);
	try {
		const frame = await adapter.listLogs(
			metricParamsToShield360Query(params, "logs")
		);
		const rows = (frame.rows || []).map(denormalizeLogToClickHouseRow);
		const offset = params.offset || 0;
		const limit = params.limit || 25;
		// SHIELD: application logs — an adapter that paged (ClickHouse applies
		// OFFSET) returns one page; slicing that again by the offset left every
		// page after the first empty. Only a source that ignored paging and
		// returned more than a page is sliced here.
		const page = rows.length > limit ? rows.slice(offset, offset + limit) : rows;
		return {
			err: null,
			records: page,
			total: Number(frame.meta?.rowsScanned) || rows.length,
			freshness: frame.meta?.freshness || "live",
		};
	} catch (error) {
		rethrowIfSourceFailure(error);
		return { err: facadeErrorMessage(error), records: [], total: 0 };
	}
}

export async function getLogByRowId(
	rowId: string,
	params: Pick<
		MetricParams,
		"databaseConfigId" | "sourceId" | "environment"
	> & {
		aroundTimestamp?: string | Date;
		// SHIELD: application logs — narrow the lookup to the row's service and trace.
		serviceName?: string;
		traceId?: string;
	} = {}
) {
	const contextParams = {
		timeLimit: { start: new Date(0), end: new Date(), type: "all" },
		...params,
	} as MetricParams;
	const { adapter } = await resolveSignalReadContext("logs", contextParams);
	try {
		const log = await adapter.getLog(rowId, {
			aroundTimestamp: params.aroundTimestamp,
			serviceName: params.serviceName,
			traceId: params.traceId,
		});
		return {
			err: null,
			record: log ? denormalizeLogToClickHouseRow(log) : undefined,
		};
	} catch (error) {
		rethrowIfSourceFailure(error);
		return { err: facadeErrorMessage(error), record: undefined };
	}
}

export async function getLogsConfig(params: MetricParams) {
	const { adapter } = await resolveSignalReadContext("logs", params);
	try {
		const query = metricParamsToShield360Query(params, "logs");
		// SHIELD: application logs — the severity and environment filters need
		// their values too; each is best effort, as the services are.
		const [services, severities, environments] = await Promise.all(
			["service.name", "severity", "deployment.environment"].map((key) =>
				adapter.distinctValues(key, query).catch(() => [] as string[])
			)
		);
		return {
			err: null,
			data: [{ services, severities, environments, logSources: [...LOG_SOURCES], totalRows: 0 }],
		};
	} catch (error) {
		rethrowIfSourceFailure(error);
		return { err: facadeErrorMessage(error), data: [] };
	}
}

export async function getLogAttributeKeys(params: MetricParams) {
	const { adapter } = await resolveSignalReadContext("logs", params);
	try {
		const keys = await adapter.attributeKeys(
			"logs",
			metricParamsToShield360Query(params, "logs").timeRange
		);
		return {
			err: null,
			spanAttributeKeys: [],
			resourceAttributeKeys: keys,
			logAttributeKeys: keys,
			scopeAttributeKeys: [],
		};
	} catch (error) {
		rethrowIfSourceFailure(error);
		return {
			err: facadeErrorMessage(error),
			spanAttributeKeys: [],
			resourceAttributeKeys: [],
			logAttributeKeys: [],
			scopeAttributeKeys: [],
		};
	}
}

export async function getLogsSummary(params: MetricParams) {
	const { adapter } = await resolveSignalReadContext("logs", params);
	try {
		const frame = await adapter.logTimeSeries(
			metricParamsToShield360Query(params, "logs")
		);
		const buckets = (frame.rows || []).map((row) => {
			const record = row as Record<string, unknown>;
			const count = Number(record.count ?? record.value ?? 0);
			return {
				...record,
				label: String(record.label || record.timestamp || ""),
				count: Number.isFinite(count) ? count : 0,
			};
		});
		return {
			err: null,
			bucket: "auto",
			buckets,
			total: buckets.reduce((sum, row) => sum + row.count, 0),
			peak: buckets.reduce((max, row) => Math.max(max, row.count), 0),
		};
	} catch (error) {
		rethrowIfSourceFailure(error);
		return {
			err: facadeErrorMessage(error),
			bucket: "auto",
			buckets: [],
			total: 0,
			peak: 0,
		};
	}
}

// SHIELD: log explorer — facets, volume by level and patterns. A source whose
// adapter has none says so instead of showing empty panels.
async function explorerRead<T>(params: MetricParams, read: (adapter: Awaited<ReturnType<typeof resolveSignalReadContext>>["adapter"]) => Promise<T> | undefined): Promise<{ err: string | null; data: T | null; unsupported?: boolean }> {
	const { adapter } = await resolveSignalReadContext("logs", params);
	try {
		const pending = read(adapter);
		if (!pending) return { err: null, data: null, unsupported: true };
		return { err: null, data: await pending };
	} catch (error) {
		rethrowIfSourceFailure(error);
		return { err: facadeErrorMessage(error), data: null };
	}
}

export async function getLogFacets(params: MetricParams) {
	const result = await explorerRead(params, (adapter) => adapter.logFacets?.(metricParamsToShield360Query(params, "logs")));
	return { err: result.err, unsupported: result.unsupported === true, facets: result.data?.facets ?? {}, fields: result.data?.fields ?? {} };
}

export async function getLogLevelSeries(params: MetricParams) {
	const result = await explorerRead(params, (adapter) => adapter.logLevelSeries?.(metricParamsToShield360Query(params, "logs")));
	return { err: result.err, unsupported: result.unsupported === true, rows: result.data?.rows ?? [] };
}

export async function getLogPatterns(params: MetricParams) {
	const result = await explorerRead(params, (adapter) => adapter.logPatterns?.(metricParamsToShield360Query(params, "logs")));
	return { err: result.err, unsupported: result.unsupported === true, patterns: result.data?.rows ?? [] };
}

// SHIELD: log explorer — surrounding lines; a source without them says so.
export async function getLogContext(
	anchor: LogContextAnchor,
	params: Pick<MetricParams, "databaseConfigId" | "sourceId" | "environment"> = {}
): Promise<{ err: string | null; unsupported?: boolean; lines: LogContextLine[] }> {
	const contextParams = { timeLimit: { start: new Date(0), end: new Date(), type: "all" }, ...params } as MetricParams;
	const result = await explorerRead(contextParams, (adapter) => adapter.logContext?.(anchor));
	return { err: result.err, unsupported: result.unsupported === true, lines: result.data ?? [] };
}
