import { SIGN_IN_EVENTS_TABLE } from "@/lib/platform/account-protection/table-details";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "create-sign-in-events";

/**
 * Normalised sign-in events from identity providers (Entra ID, Okta, Google
 * Workspace) and Shield360's own auth, in one table so the baseline engine
 * can learn patterns and spot anomalies across all sources.
 *
 * Each sync replaces a connector's window (ReplacingMergeTree on synced_at).
 * Local auth events are written one-at-a-time and never replaced.
 */
export default async function CreateSignInEventsMigration(databaseConfigId?: string) {
	const queries = [
		`
		CREATE TABLE IF NOT EXISTS ${SIGN_IN_EVENTS_TABLE} (
			database_config_id LowCardinality(String),
			connector_id LowCardinality(String),
			source LowCardinality(String),
			event_id String,
			timestamp DateTime64(3),
			upn String DEFAULT '',
			email String DEFAULT '',
			display_name String DEFAULT '',
			outcome LowCardinality(String),
			failure_reason String DEFAULT '',
			ip_address String DEFAULT '',
			country LowCardinality(String) DEFAULT '',
			city String DEFAULT '',
			latitude Float64 DEFAULT 0,
			longitude Float64 DEFAULT 0,
			user_agent String DEFAULT '',
			device_id String DEFAULT '',
			device_name String DEFAULT '',
			os LowCardinality(String) DEFAULT '',
			browser LowCardinality(String) DEFAULT '',
			client_app LowCardinality(String) DEFAULT '',
			is_interactive UInt8 DEFAULT 1,
			mfa_satisfied UInt8 DEFAULT 0,
			risk_level LowCardinality(String) DEFAULT '',
			risk_detail String DEFAULT '',
			conditional_access_status LowCardinality(String) DEFAULT '',
			is_service_account UInt8 DEFAULT 0,
			synced_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = ReplacingMergeTree(synced_at)
		PARTITION BY toYYYYMM(timestamp)
		ORDER BY (database_config_id, upn, timestamp, event_id)
		TTL toDateTime(timestamp) + INTERVAL 730 DAY DELETE;
		`,
	];

	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries });
}
