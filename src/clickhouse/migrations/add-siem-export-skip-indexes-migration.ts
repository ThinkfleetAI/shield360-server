import { AGENT_TOOL_CALLS_TABLE } from "@/lib/platform/agent-gateway/table-details";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "add-siem-export-skip-indexes-2026-09-28";

/**
 * SHIELD: minmax skip indexes for the SIEM exporter's cursors.
 *
 * The exporter reads each stream from its cursor on the time a row arrived
 * (`ingested_at`) or was written (`created_at`). Those columns are not the
 * leading sort key, and changing a sort key in place is not possible, so a
 * minmax index lets ClickHouse skip every granule written before the cursor
 * instead of reading them. Rows arrive roughly in time order, so the ranges
 * per granule are tight and the index is effective.
 *
 * Idempotent (`IF NOT EXISTS`), and materialised so existing parts benefit.
 */
export default async function AddSiemExportSkipIndexesMigration(databaseConfigId?: string) {
	const queries = [
		`ALTER TABLE ${COLLECTOR_TABLES.guardEvents} ADD INDEX IF NOT EXISTS idx_siem_ingested_at ingested_at TYPE minmax GRANULARITY 1`,
		`ALTER TABLE ${COLLECTOR_TABLES.networkObservations} ADD INDEX IF NOT EXISTS idx_siem_ingested_at ingested_at TYPE minmax GRANULARITY 1`,
		`ALTER TABLE ${AGENT_TOOL_CALLS_TABLE} ADD INDEX IF NOT EXISTS idx_siem_created_at created_at TYPE minmax GRANULARITY 1`,
		`ALTER TABLE ${COLLECTOR_TABLES.guardEvents} MATERIALIZE INDEX idx_siem_ingested_at`,
		`ALTER TABLE ${COLLECTOR_TABLES.networkObservations} MATERIALIZE INDEX idx_siem_ingested_at`,
		`ALTER TABLE ${AGENT_TOOL_CALLS_TABLE} MATERIALIZE INDEX idx_siem_created_at`,
	];

	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries,
	});
}
