import { SPAN_ENVIRONMENT_COLUMN_QUERIES } from "@/lib/platform/otlp/environment-column";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "add-otel-traces-span-environment-2026-10-13";

/**
 * SHIELD: `otel_traces.SpanEnvironment`, the span attribute
 * `gen_ai.environment` as its own column, so the environment filter stops
 * reading the whole SpanAttributes map (lib/platform/otlp/environment-column.ts).
 *
 * Adding a MATERIALIZED column changes metadata only; the collector's inserts
 * name their columns and are unaffected. MATERIALIZE COLUMN fills the parts
 * already written, in the background. Idempotent (`IF NOT EXISTS`).
 */
export default async function AddOtelTracesSpanEnvironmentMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [...SPAN_ENVIRONMENT_COLUMN_QUERIES],
	});
}
