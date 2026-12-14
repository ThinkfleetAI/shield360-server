import { M365_COPILOT_ACTIVITY_TABLE, M365_COPILOT_INTERACTIONS_TABLE } from "@/lib/platform/m365-copilot/constants";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "create-m365-copilot-tables";

/**
 * SHIELD: Microsoft 365 Copilot (lib/platform/m365-copilot).
 *
 * Activity: each person's last Copilot use per app, as the usage report has
 * it; a sync replaces its connector's rows. Interactions: one row per audit
 * record or exported prompt or response, metadata only, with the text only
 * when the organisation opted in, encrypted. People are kept as the identity
 * rules decide (m365-copilot/identity.ts): a company identity in full, anyone
 * else masked with a keyed hash. Interactions age out after a year.
 */
export default async function CreateM365CopilotTablesMigration(databaseConfigId?: string) {
	const queries = [
		`
		CREATE TABLE IF NOT EXISTS ${M365_COPILOT_ACTIVITY_TABLE} (
			database_config_id LowCardinality(String),
			connector_id LowCardinality(String),
			user String DEFAULT '',
			user_hash String DEFAULT '',
			user_name String DEFAULT '',
			display_name String DEFAULT '',
			app LowCardinality(String),
			last_activity Date,
			report_date Date,
			synced_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = ReplacingMergeTree(synced_at)
		ORDER BY (database_config_id, connector_id, user_hash, user, app);
		`,
		`
		CREATE TABLE IF NOT EXISTS ${M365_COPILOT_INTERACTIONS_TABLE} (
			database_config_id LowCardinality(String),
			connector_id LowCardinality(String),
			source LowCardinality(String),
			record_id String,
			user String DEFAULT '',
			user_hash String DEFAULT '',
			user_name String DEFAULT '',
			app LowCardinality(String),
			host LowCardinality(String) DEFAULT '',
			created_at DateTime64(3),
			thread_id String DEFAULT '',
			interaction_type LowCardinality(String) DEFAULT '',
			prompts UInt16 DEFAULT 0,
			responses UInt16 DEFAULT 0,
			resources UInt16 DEFAULT 0,
			sensitivity_labels Array(String) DEFAULT [],
			policy_hits UInt16 DEFAULT 0,
			jailbreak UInt8 DEFAULT 0,
			xpia UInt8 DEFAULT 0,
			web_search UInt8 DEFAULT 0,
			models Array(String) DEFAULT [],
			content String DEFAULT '',
			synced_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = ReplacingMergeTree(synced_at)
		PARTITION BY toYYYYMM(created_at)
		ORDER BY (database_config_id, connector_id, source, record_id)
		TTL toDateTime(created_at) + INTERVAL 365 DAY DELETE;
		`,
	];
	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries });
}
