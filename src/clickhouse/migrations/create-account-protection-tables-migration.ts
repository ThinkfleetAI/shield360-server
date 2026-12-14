import {
	ACCOUNT_BASELINES_TABLE,
	ACCOUNT_ANOMALIES_TABLE,
} from "@/lib/platform/account-protection/table-details";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "create-account-protection-tables";

/**
 * Account behavioral baselines and detected anomalies.
 *
 * Baselines are one row per UPN, updated hourly by the learning cron.
 * Anomalies are written when a sign-in deviates from the baseline.
 */
export default async function CreateAccountProtectionTablesMigration(databaseConfigId?: string) {
	const queries = [
		`
		CREATE TABLE IF NOT EXISTS ${ACCOUNT_BASELINES_TABLE} (
			database_config_id LowCardinality(String),
			upn String,
			is_service_account UInt8 DEFAULT 0,
			learning_started DateTime64(3),
			learning_ended Nullable(DateTime64(3)),
			observation_count UInt32 DEFAULT 0,
			known_ips String DEFAULT '[]',
			known_countries String DEFAULT '[]',
			known_cities String DEFAULT '[]',
			known_devices String DEFAULT '[]',
			known_user_agents String DEFAULT '[]',
			known_client_apps String DEFAULT '[]',
			hour_histogram String DEFAULT '[]',
			weekday_histogram String DEFAULT '[]',
			avg_logins_per_day Float32 DEFAULT 0,
			max_logins_per_day UInt32 DEFAULT 0,
			avg_failed_per_day Float32 DEFAULT 0,
			max_failed_per_day UInt32 DEFAULT 0,
			status LowCardinality(String) DEFAULT 'learning',
			updated_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = ReplacingMergeTree(updated_at)
		ORDER BY (database_config_id, upn);
		`,
		`
		CREATE TABLE IF NOT EXISTS ${ACCOUNT_ANOMALIES_TABLE} (
			database_config_id LowCardinality(String),
			anomaly_id String,
			detected_at DateTime64(3),
			upn String,
			is_service_account UInt8 DEFAULT 0,
			anomaly_type LowCardinality(String),
			severity LowCardinality(String),
			sign_in_event_id String DEFAULT '',
			ip_address String DEFAULT '',
			country LowCardinality(String) DEFAULT '',
			city String DEFAULT '',
			device_id String DEFAULT '',
			previous_ip String DEFAULT '',
			previous_country LowCardinality(String) DEFAULT '',
			previous_city String DEFAULT '',
			distance_km Float64 DEFAULT 0,
			time_between_seconds UInt64 DEFAULT 0,
			failed_count UInt32 DEFAULT 0,
			window_minutes UInt32 DEFAULT 0,
			description String DEFAULT '',
			baseline_snapshot String DEFAULT '',
			status LowCardinality(String) DEFAULT 'open',
			resolved_by String DEFAULT '',
			resolved_at Nullable(DateTime64(3)),
			resolution_note String DEFAULT ''
		) ENGINE = ReplacingMergeTree(detected_at)
		PARTITION BY toYYYYMM(detected_at)
		ORDER BY (database_config_id, upn, detected_at, anomaly_id)
		TTL toDateTime(detected_at) + INTERVAL 730 DAY DELETE;
		`,
	];

	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries });
}
