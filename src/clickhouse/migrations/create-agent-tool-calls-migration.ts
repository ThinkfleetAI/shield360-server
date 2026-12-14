import { AGENT_TOOL_CALLS_TABLE } from "@/lib/platform/agent-gateway/table-details";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "create-agent-tool-calls";

/**
 * Every tool search and call an agent makes through the Shield360 MCP gateway.
 *
 * What was asked, of which tool, whether it was allowed, how it ended and how
 * long it took — never the arguments or results themselves, only their sizes:
 * those can carry exactly the data this log exists to account for.
 */

export default async function CreateAgentToolCallsMigration(databaseConfigId?: string) {
	const queries = [
		`
		CREATE TABLE IF NOT EXISTS ${AGENT_TOOL_CALLS_TABLE} (
			id UUID DEFAULT generateUUIDv4(),
			database_config_id LowCardinality(String),
			agent_id String,
			agent_name String,
			method LowCardinality(String),
			tool String DEFAULT '',
			resource_id String DEFAULT '',
			resource_kind LowCardinality(String) DEFAULT '',
			outcome LowCardinality(String),
			error String DEFAULT '',
			query String DEFAULT '',
			result_count UInt32 DEFAULT 0,
			args_bytes UInt32 DEFAULT 0,
			result_bytes UInt32 DEFAULT 0,
			duration_ms UInt32 DEFAULT 0,
			created_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = MergeTree()
		PARTITION BY toYYYYMM(created_at)
		ORDER BY (database_config_id, agent_id, created_at)
		TTL toDateTime(created_at) + INTERVAL 400 DAY DELETE
		SETTINGS index_granularity = 8192;
		`,
	];

	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries,
	});
}
