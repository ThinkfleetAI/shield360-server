import migrationHelper from "./migration-helper";
import { RASP_COMPONENTS_SCHEMA, RASP_EVENTS_SCHEMA } from "@/lib/platform/collector/schema";
import { RASP_RETENTION_DEFAULT_DAYS } from "@/lib/platform/retention/rasp-retention";

const MIGRATION_ID = "add-rasp-retention";

/**
 * SHIELD: runtime protection retention — the RASP tables keep rows for the
 * tenant's chosen periods instead of fixed ones. Each row gets its own expiry
 * (stamped at ingest from the tenant's setting), the row TTL and the
 * snippet's column TTL act on it, and rows written before this read the
 * periods the tables had (the column defaults), so nothing is kept longer or
 * removed sooner than before. Safe on tables created before or after the
 * columns existed: ADD COLUMN IF NOT EXISTS, and MODIFY TTL / MODIFY COLUMN
 * set the same thing however often they run.
 */
export function raspRetentionQueries(): string[] {
	const events = RASP_EVENTS_SCHEMA.table;
	const components = RASP_COMPONENTS_SCHEMA.table;
	const d = RASP_RETENTION_DEFAULT_DAYS;
	return [
		`ALTER TABLE ${events} ADD COLUMN IF NOT EXISTS expires_at DateTime DEFAULT toDateTime(occurred_at) + INTERVAL ${d.events} DAY AFTER count`,
		`ALTER TABLE ${events} ADD COLUMN IF NOT EXISTS snippet_expires_at DateTime DEFAULT toDateTime(occurred_at) + INTERVAL ${d.snippets} DAY AFTER expires_at`,
		`ALTER TABLE ${events} MODIFY COLUMN snippet String TTL snippet_expires_at`,
		`ALTER TABLE ${events} MODIFY TTL expires_at DELETE`,
		`ALTER TABLE ${components} ADD COLUMN IF NOT EXISTS expires_at DateTime DEFAULT toDateTime(seen_at) + INTERVAL ${d.components} DAY AFTER version`,
		`ALTER TABLE ${components} MODIFY TTL expires_at DELETE`,
	];
}

export default async function AddRaspRetentionMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: raspRetentionQueries(),
	});
}
