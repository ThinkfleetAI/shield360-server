jest.mock("@/clickhouse/migrations/migration-helper", () => ({
	__esModule: true,
	default: jest.fn(async () => ({ migrationExist: false, queriesRun: true })),
}));

import migrationHelper from "@/clickhouse/migrations/migration-helper";
import AddOtelTracesSpanEnvironmentMigration from "@/clickhouse/migrations/add-otel-traces-span-environment-migration";
import {
	SPAN_ENVIRONMENT_COLUMN_QUERIES,
	environmentWhereSql,
	isMissingSpanEnvironmentColumn,
	usesSpanEnvironmentColumn,
	withSpanEnvironmentFromMap,
} from "@/lib/platform/otlp/environment-column";

describe("span environment column", () => {
	it("matches the resource attribute or the materialized span attribute", () => {
		expect(environmentWhereSql("'prod', 'staging'")).toBe(
			"(ResourceAttributes['deployment.environment'] IN ('prod', 'staging') OR SpanEnvironment IN ('prod', 'staging'))"
		);
	});

	it("materializes exactly the span attribute the filter used to read", () => {
		expect(SPAN_ENVIRONMENT_COLUMN_QUERIES).toEqual([
			"ALTER TABLE otel_traces ADD COLUMN IF NOT EXISTS SpanEnvironment LowCardinality(String) MATERIALIZED SpanAttributes['gen_ai.environment']",
			"ALTER TABLE otel_traces MATERIALIZE COLUMN SpanEnvironment",
		]);
	});

	it("rewrites every use of the column back to the map lookup", () => {
		const sql = `SELECT 1 WHERE ${environmentWhereSql("'a'")} AND x IN (SELECT 1 WHERE ${environmentWhereSql("'b'")})`;
		expect(usesSpanEnvironmentColumn(sql)).toBe(true);
		const legacy = withSpanEnvironmentFromMap(sql);
		expect(usesSpanEnvironmentColumn(legacy)).toBe(false);
		expect(legacy).toBe(
			"SELECT 1 WHERE (ResourceAttributes['deployment.environment'] IN ('a') OR SpanAttributes['gen_ai.environment'] IN ('a')) AND x IN (SELECT 1 WHERE (ResourceAttributes['deployment.environment'] IN ('b') OR SpanAttributes['gen_ai.environment'] IN ('b')))"
		);
		expect(usesSpanEnvironmentColumn(undefined)).toBe(false);
	});

	it("recognizes only the column itself being unknown", () => {
		// The analyzer (24.x) and the old interpreter word it differently.
		expect(
			isMissingSpanEnvironmentColumn(
				"Code: 47. DB::Exception: Unknown expression or table expression identifier 'SpanEnvironment' in scope SELECT 1. (UNKNOWN_IDENTIFIER)"
			)
		).toBe(true);
		expect(
			isMissingSpanEnvironmentColumn(
				new Error("Missing columns: 'SpanEnvironment' while processing query")
			)
		).toBe(true);
		expect(
			isMissingSpanEnvironmentColumn(
				"Unknown expression identifier 'Nope' in scope SELECT 1. Maybe you meant: ['SpanEnvironment']"
			)
		).toBe(false);
		expect(isMissingSpanEnvironmentColumn("Memory limit exceeded")).toBe(false);
		expect(isMissingSpanEnvironmentColumn(null)).toBe(false);
	});

	it("runs the column queries as one migration", async () => {
		await AddOtelTracesSpanEnvironmentMigration("db-1");
		expect(migrationHelper).toHaveBeenCalledWith({
			clickhouseMigrationId: "add-otel-traces-span-environment-2026-10-13",
			databaseConfigId: "db-1",
			queries: [...SPAN_ENVIRONMENT_COLUMN_QUERIES],
		});
	});
});
