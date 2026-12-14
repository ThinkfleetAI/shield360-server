import {
	DIRECTORY_DEVICES_TABLE,
	DIRECTORY_PEOPLE_TABLE,
	DIRECTORY_USER_MAP_TABLE,
} from "@/lib/platform/identity/table-details";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "create-directory-tables";

/**
 * People and devices as the organisation's own systems describe them — the
 * directory (Entra ID), device management (Intune) and security tools
 * (Defender, CrowdStrike, Rapid7, Datadog) — so a person or computer the
 * collector reports can be shown with department, owner and risk.
 *
 * Tenants can share a ClickHouse database, so every row carries its
 * database config, first in the sort key, as the collector tables do.
 *
 * Each sync replaces a connector's rows (ReplacingMergeTree on synced_at,
 * then older rows deleted), so a person who left disappears on the next run.
 */
export default async function CreateDirectoryTablesMigration(databaseConfigId?: string) {
	const queries = [
		`
		CREATE TABLE IF NOT EXISTS ${DIRECTORY_PEOPLE_TABLE} (
			database_config_id LowCardinality(String),
			connector_id LowCardinality(String),
			source LowCardinality(String),
			external_id String,
			upn String DEFAULT '',
			email String DEFAULT '',
			account_name String DEFAULT '',
			display_name String DEFAULT '',
			department LowCardinality(String) DEFAULT '',
			job_title String DEFAULT '',
			manager_name String DEFAULT '',
			manager_upn String DEFAULT '',
			office String DEFAULT '',
			employee_id String DEFAULT '',
			enabled UInt8 DEFAULT 1,
			synced_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = ReplacingMergeTree(synced_at)
		ORDER BY (database_config_id, connector_id, external_id);
		`,
		`
		CREATE TABLE IF NOT EXISTS ${DIRECTORY_DEVICES_TABLE} (
			database_config_id LowCardinality(String),
			connector_id LowCardinality(String),
			source LowCardinality(String),
			external_id String,
			host_key String,
			host_name String DEFAULT '',
			serial String DEFAULT '',
			os String DEFAULT '',
			os_version String DEFAULT '',
			primary_user String DEFAULT '',
			last_user String DEFAULT '',
			last_seen Nullable(DateTime64(3)),
			compliance LowCardinality(String) DEFAULT '',
			health LowCardinality(String) DEFAULT '',
			risk_level LowCardinality(String) DEFAULT '',
			risk_score Float32 DEFAULT 0,
			open_alerts UInt32 DEFAULT 0,
			critical_vulns UInt32 DEFAULT 0,
			severe_vulns UInt32 DEFAULT 0,
			apps String DEFAULT '',
			synced_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = ReplacingMergeTree(synced_at)
		ORDER BY (database_config_id, connector_id, external_id);
		`,
		`
		CREATE TABLE IF NOT EXISTS ${DIRECTORY_USER_MAP_TABLE} (
			database_config_id LowCardinality(String),
			user_name String,
			connector_id LowCardinality(String),
			external_id String,
			upn String DEFAULT '',
			display_name String DEFAULT '',
			department LowCardinality(String) DEFAULT '',
			job_title String DEFAULT '',
			manager_name String DEFAULT '',
			match_method LowCardinality(String),
			synced_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = ReplacingMergeTree(synced_at)
		ORDER BY (database_config_id, user_name);
		`,
	];

	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries });
}
