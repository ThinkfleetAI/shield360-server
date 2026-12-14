import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-rasp-attack-agent-columns";

/**
 * SHIELD: AI attack agents — runtime protection events of `ai_attack_agent`
 * keep the client kind (`ai_attack_agent` / `scanner`) and the reason the
 * client was marked (`fingerprint`, `oast`, `behavior`, `tripwire`;
 * sdk/rasp/README.md "AI attack agents"). Rows written before read empty.
 */
export function raspAttackAgentColumnQueries(): string[] {
	const t = COLLECTOR_TABLES.raspEvents;
	return [
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS client_kind LowCardinality(String) DEFAULT ''`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS agent_reason LowCardinality(String) DEFAULT ''`,
	];
}

export default async function AddRaspAttackAgentColumnsMigration(databaseConfigId?: string) {
	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries: raspAttackAgentColumnQueries() });
}
