import migrationHelper from "./migration-helper";
import {
	COPILOT_AUDIT_EVENTS_TABLE,
	COPILOT_ORG_DAILY_TABLE,
	COPILOT_SEAT_ACTIVITY_TABLE,
	COPILOT_USAGE_BREAKDOWN_TABLE,
	COPILOT_USER_DAILY_TABLE,
} from "@/lib/platform/copilot/table-details";

const MIGRATION_ID = "create-copilot-usage-tables";

/**
 * SHIELD: GitHub Copilot usage as GitHub reports it (see
 * lib/platform/copilot). Every row carries the tenant and the connector that
 * wrote it; re-reading a day replaces it (ReplacingMergeTree on synced_at).
 */
export default async function CreateCopilotUsageTablesMigration(databaseConfigId?: string) {
	const keys = `database_config_id LowCardinality(String),
				connector_id LowCardinality(String),
				scope LowCardinality(String),
				owner LowCardinality(String)`;
	const counts = `user_initiated_interaction_count UInt64 DEFAULT 0,
				code_generation_activity_count UInt64 DEFAULT 0,
				code_acceptance_activity_count UInt64 DEFAULT 0,
				loc_suggested_to_add_sum UInt64 DEFAULT 0,
				loc_suggested_to_delete_sum UInt64 DEFAULT 0,
				loc_added_sum UInt64 DEFAULT 0,
				loc_deleted_sum UInt64 DEFAULT 0`;
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`CREATE TABLE IF NOT EXISTS ${COPILOT_USER_DAILY_TABLE} (
				${keys},
				day Date,
				user_login String,
				user_id String DEFAULT '',
				${counts},
				ai_credits_used Float64 DEFAULT 0,
				used_agent UInt8 DEFAULT 0,
				used_chat UInt8 DEFAULT 0,
				used_cli UInt8 DEFAULT 0,
				used_cloud_agent UInt8 DEFAULT 0,
				used_code_review UInt8 DEFAULT 0,
				cli_session_count UInt64 DEFAULT 0,
				cli_request_count UInt64 DEFAULT 0,
				cli_prompt_tokens UInt64 DEFAULT 0,
				cli_output_tokens UInt64 DEFAULT 0,
				vscode_agent_session_count UInt64 DEFAULT 0,
				adoption_phase LowCardinality(String) DEFAULT '',
				synced_at DateTime64(3) DEFAULT now64(3)
			) ENGINE = ReplacingMergeTree(synced_at)
			ORDER BY (database_config_id, connector_id, day, user_login)`,
			`CREATE TABLE IF NOT EXISTS ${COPILOT_USAGE_BREAKDOWN_TABLE} (
				${keys},
				day Date,
				user_login String,
				dimension LowCardinality(String),
				ide LowCardinality(String) DEFAULT '',
				feature LowCardinality(String) DEFAULT '',
				language LowCardinality(String) DEFAULT '',
				model LowCardinality(String) DEFAULT '',
				${counts},
				synced_at DateTime64(3) DEFAULT now64(3)
			) ENGINE = ReplacingMergeTree(synced_at)
			ORDER BY (database_config_id, connector_id, day, user_login, dimension, ide, feature, language, model)`,
			`CREATE TABLE IF NOT EXISTS ${COPILOT_ORG_DAILY_TABLE} (
				${keys},
				day Date,
				daily_active_users UInt64 DEFAULT 0,
				weekly_active_users UInt64 DEFAULT 0,
				monthly_active_users UInt64 DEFAULT 0,
				monthly_active_chat_users UInt64 DEFAULT 0,
				monthly_active_agent_users UInt64 DEFAULT 0,
				daily_active_cli_users UInt64 DEFAULT 0,
				daily_active_cloud_agent_users UInt64 DEFAULT 0,
				daily_active_vscode_agent_users UInt64 DEFAULT 0,
				${counts},
				synced_at DateTime64(3) DEFAULT now64(3)
			) ENGINE = ReplacingMergeTree(synced_at)
			ORDER BY (database_config_id, connector_id, day)`,
			`CREATE TABLE IF NOT EXISTS ${COPILOT_SEAT_ACTIVITY_TABLE} (
				${keys},
				user_login String,
				plan LowCardinality(String) DEFAULT '',
				assigning_team String DEFAULT '',
				created_at Nullable(DateTime64(3)),
				last_activity_at Nullable(DateTime64(3)),
				last_activity_editor String DEFAULT '',
				last_authenticated_at Nullable(DateTime64(3)),
				pending_cancellation_date Nullable(Date),
				synced_at DateTime64(3) DEFAULT now64(3)
			) ENGINE = ReplacingMergeTree(synced_at)
			ORDER BY (database_config_id, connector_id, user_login)`,
			`CREATE TABLE IF NOT EXISTS ${COPILOT_AUDIT_EVENTS_TABLE} (
				${keys},
				event_id String,
				at DateTime64(3),
				action LowCardinality(String),
				actor String DEFAULT '',
				target_user String DEFAULT '',
				target_team String DEFAULT '',
				operation_type LowCardinality(String) DEFAULT '',
				synced_at DateTime64(3) DEFAULT now64(3)
			) ENGINE = ReplacingMergeTree(synced_at)
			ORDER BY (database_config_id, connector_id, at, event_id)`,
		],
	});
}
