import type { MetricParams } from "@/lib/platform/common";
import { metricParamsToShield360Query } from "@/lib/platform/connectors/datasource/clickhouse/query-map";
import { facadeErrorMessage, resolveSignalReadContext, rethrowIfSourceFailure } from "@/lib/platform/connectors/datasource/facade";

// SHIELD: traces explorer — the facets through the data-source facade. A source
// whose adapter has none says so instead of showing empty facets.
export async function readTraceFacets(params: MetricParams) {
	const { adapter } = await resolveSignalReadContext("traces", params);
	if (!adapter.traceFacets) return { err: null, unsupported: true, facets: {}, duration: null };
	try {
		const result = await adapter.traceFacets(metricParamsToShield360Query(params, "traces"));
		return { err: null, unsupported: false, ...result };
	} catch (error) {
		rethrowIfSourceFailure(error);
		return { err: facadeErrorMessage(error), unsupported: false, facets: {}, duration: null };
	}
}
