import { connectorReadDataCollector } from "@/lib/platform/common";
import { QueryError } from "@/lib/query/errors";
import { readSettings } from "@/lib/query/limits";
import { OTEL_METRICS, listStaticSources, promName, staticSource, type OtelMetricType, type ResolvedSource } from "@/lib/query/sources";
import getMessage from "@/constants/messages";

// SHIELD: query engine — the OTel metrics a data source has, and resolving a
// query's metric names to sources.
//
// Fixed sources (sources.ts) win. Any other name is an OTel metric, matched by
// its exact name or its Prometheus-style name (dots as underscores), with
// `_bucket`, `_count` and `_sum` for a histogram's parts. The catalog is the
// last day's metric names per data source, cached for five minutes.

export type OtelMetric = { name: string; type: OtelMetricType; monotonic: boolean };

const CATALOG_TTL_MS = 5 * 60_000;
const CATALOG_LIMIT = 5_000;
const catalogs = new Map<string, { at: number; value: Promise<OtelMetric[]> }>();

async function loadCatalog(tenant: string): Promise<OtelMetric[]> {
	const read = async (type: OtelMetricType): Promise<OtelMetric[]> => {
		const table = OTEL_METRICS.tables[type];
		const monotonic = type === "sum" ? "toUInt8(max(IsMonotonic))" : "toUInt8(0)";
		const { data, err } = await connectorReadDataCollector(
			{
				query: `SELECT MetricName AS name, ${monotonic} AS monotonic FROM ${table} WHERE TimeUnix > now() - INTERVAL 1 DAY GROUP BY name ORDER BY name LIMIT {limit:UInt32}`,
				query_params: { limit: CATALOG_LIMIT },
				clickhouse_settings: readSettings() as never,
			},
			"query",
			tenant
		);
		if (err) throw new QueryError(503, "unavailable", getMessage().QUERY_SOURCE_UNAVAILABLE);
		return ((data as Record<string, unknown>[]) || []).map((row) => ({ name: String(row.name ?? ""), type, monotonic: Number(row.monotonic) === 1 }));
	};
	const parts = await Promise.all((Object.keys(OTEL_METRICS.tables) as OtelMetricType[]).map(read));
	return parts.flat().filter((m) => m.name);
}

/** A data source's OTel metrics. */
export function otelCatalog(tenant: string, now = Date.now()): Promise<OtelMetric[]> {
	const hit = catalogs.get(tenant);
	if (hit && now - hit.at < CATALOG_TTL_MS) return hit.value;
	const value = loadCatalog(tenant);
	catalogs.set(tenant, { at: now, value });
	value.catch(() => catalogs.delete(tenant));
	return value;
}

export function clearCatalogCache(): void {
	catalogs.clear();
}

const otelSource = (metric: OtelMetric, part: "value" | "bucket" | "count" | "sum"): ResolvedSource => ({
	type: "otel",
	metric: metric.name,
	table: metric.type,
	part,
	kind: metric.type === "gauge" || (metric.type === "sum" && !metric.monotonic) ? "gauge" : "counter",
	workspace: OTEL_METRICS.workspace,
	module: OTEL_METRICS.module,
	permission: OTEL_METRICS.permission,
});

/** A query's metric name in an OTel catalog; null when nothing sent it. */
export function resolveOtel(name: string, catalog: readonly OtelMetric[]): ResolvedSource | null {
	const exact = catalog.filter((m) => m.name === name);
	const candidates = exact.length ? exact : catalog.filter((m) => promName(m.name) === name);
	const plain = candidates.filter((m) => m.type !== "histogram");
	if (plain.length > 1) throw new QueryError(400, "unknown_source", getMessage().QUERY_AMBIGUOUS_METRIC(name));
	if (plain.length === 1) return otelSource(plain[0], "value");
	for (const part of ["bucket", "count", "sum"] as const) {
		const suffix = `_${part}`;
		if (!name.endsWith(suffix)) continue;
		const base = name.slice(0, -suffix.length);
		const histograms = catalog.filter((m) => m.type === "histogram" && (m.name === base || promName(m.name) === base));
		if (histograms.length > 1) throw new QueryError(400, "unknown_source", getMessage().QUERY_AMBIGUOUS_METRIC(name));
		if (histograms.length === 1) return otelSource(histograms[0], part);
	}
	return null;
}

/** Whether a name is a fixed source; anything else is read as an OTel metric. */
export const isStaticName = (name: string) => staticSource(name) !== null;

/** Every fixed source's name and labels, for the editor's completion. */
export function staticCatalog() {
	return listStaticSources().map((s) => ({
		name: s.name,
		workspace: s.workspace,
		kind: s.kind,
		help: s.help,
		unit: s.unit ?? null,
		labels: Object.keys(s.labels).concat(s.buckets ? ["le"] : []),
	}));
}
