import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-security-event-trace-ids";

/**
 * SHIELD: security event trace ids — runtime protection (RASP) and AI
 * security events keep the W3C trace and span of the request they came from
 * (lib/platform/collector/trace-ids.ts), so a replay opens that trace. Rows
 * written before read empty and keep the best-effort match. Safe on tables
 * created before or after the columns existed: ADD COLUMN IF NOT EXISTS.
 */
export function securityEventTraceIdsQueries(): string[] {
	return [COLLECTOR_TABLES.raspEvents, COLLECTOR_TABLES.aiSecurityEvents].flatMap((table) => [
		`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS trace_id String DEFAULT ''`,
		`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS span_id String DEFAULT ''`,
	]);
}

export default async function AddSecurityEventTraceIdsMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: securityEventTraceIdsQueries(),
	});
}
