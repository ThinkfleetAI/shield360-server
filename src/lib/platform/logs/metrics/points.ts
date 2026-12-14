import { buildLogMetricPointsQuery } from "@/lib/platform/logs/metrics/sql";

// SHIELD: log-based metrics — reading one metric's points from the tenant's
// own ClickHouse, for the chart in the log explorer. A database the first run
// has not reached yet (no table) reads as no points.

export const LOG_METRIC_RANGES = { "1h": 3_600_000, "24h": 86_400_000, "7d": 7 * 86_400_000 } as const;
export type LogMetricRange = keyof typeof LOG_METRIC_RANGES;
export const isLogMetricRange = (v: unknown): v is LogMetricRange => typeof v === "string" && v in LOG_METRIC_RANGES;

export type LogMetricSeries = { group: Record<string, string>; points: { t: number; value: number; samples: number }[] };

export function toSeries(rows: Record<string, unknown>[]): LogMetricSeries[] {
	const byGroup = new Map<string, LogMetricSeries>();
	for (const row of rows) {
		const key = String(row.group_key ?? "");
		const labels = row.labels && typeof row.labels === "object" ? (row.labels as Record<string, string>) : {};
		const series = byGroup.get(key) || { group: { ...labels }, points: [] };
		series.points.push({ t: Number(row.bucket) * 1000, value: Number(row.value) || 0, samples: Number(row.samples) || 0 });
		byGroup.set(key, series);
	}
	return [...byGroup.values()];
}

export async function readLogMetricPoints(tenantId: string, metricId: string, range: LogMetricRange, now = new Date()): Promise<LogMetricSeries[]> {
	const { connectorReadDataCollector } = await import("@/lib/platform/common");
	const { isMissingTable } = await import("@/lib/platform/clickhouse/errors");
	const q = buildLogMetricPointsQuery(metricId, new Date(now.getTime() - LOG_METRIC_RANGES[range]), now);
	const { err, data } = await connectorReadDataCollector({ query: q.sql, query_params: q.params, clickhouse_settings: { max_execution_time: 15 } }, "query", tenantId);
	if (err && isMissingTable(err)) return [];
	if (err) throw new Error("log metric points could not be read");
	return toSeries((data as Record<string, unknown>[]) || []);
}
