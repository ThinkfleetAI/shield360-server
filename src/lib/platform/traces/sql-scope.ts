export type LegacyTraceSqlScope = {
	table: string;
	where: string;
};

/**
 * Scope legacy SQL that reads `otel_traces` directly.
 *
 * Some seeded dashboards and coding-agent rollups predate the datasource
 * adapter and still carry raw ClickHouse SQL. In hosted tenant mode those
 * queries must read the bundled collector table, but only for collectors
 * enrolled to the tenant's project/database.
 */
export function scopeLegacyOtelTracesSql(
	query: string,
	scope: LegacyTraceSqlScope
): string {
	const tableMarker = "__SHIELD360_OTEL_TRACE_SCOPE__";
	const scopedQuery = query.replace(
		/\bFROM\s+(?:[`"]?[A-Za-z0-9_-]+[`"]?\.)?`?otel_traces`?\b/gi,
		`FROM ${scope.table} ${tableMarker}`
	);

	if (scope.where === "1 = 1") {
		return scopedQuery.replaceAll(tableMarker, "");
	}

	return scopedQuery
		.replace(
			new RegExp(`${tableMarker}\\s*WHERE\\b`, "g"),
			`WHERE (${scope.where}) AND`
		)
		.replace(
			new RegExp(
				`${tableMarker}(\\s*)(GROUP\\s+BY|ORDER\\s+BY|HAVING\\b|LIMIT\\b|FORMAT\\b|SETTINGS\\b|$)`,
				"gi"
			),
			`WHERE (${scope.where}) $2`
		)
		.replaceAll(tableMarker, "");
}
