import { installTraceRollups } from "@/lib/platform/telemetry/trace-rollups/install";

/**
 * SHIELD: hourly and daily span rollups, the slim trace index, and the
 * materialized views that fill them as spans are inserted
 * (lib/platform/telemetry/trace-rollups). Runs after create-otel-tables.
 *
 * Not a recorded, run-once migration: it is reconciled on every deploy, so
 * SHIELD360_TRACE_ROLLUP_VIEWS can turn the views on — and off again (the
 * kill switch) — and a changed view definition is replaced. Only on databases
 * the platform manages; a customer's own ClickHouse is left alone. Metadata
 * only: nothing here reads an existing span. It never fails the migrations:
 * whatever happens is logged and reads stay on otel_traces.
 */
export default async function CreateTraceRollupsMigration(databaseConfigId?: string) {
	const outcome = await installTraceRollups(databaseConfigId);
	return { migrationExist: false, queriesRun: true, data: outcome };
}
