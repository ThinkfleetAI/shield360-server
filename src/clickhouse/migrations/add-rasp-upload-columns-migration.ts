import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-rasp-upload-columns";

/**
 * SHIELD: uploads — runtime protection events of `malicious_upload` and
 * `upload_backdoor` keep what the file was (real type, kind, extension, size,
 * SHA-256), the rule's engine and signature, and the directory a backdoor
 * check saw it saved in (sdk/rasp/README.md "Upload event attributes"). Never
 * the file name or content. Rows written before read empty.
 */
export function raspUploadColumnQueries(): string[] {
	const t = COLLECTOR_TABLES.raspEvents;
	return [
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS upload_type LowCardinality(String) DEFAULT ''`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS upload_kind LowCardinality(String) DEFAULT ''`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS upload_ext LowCardinality(String) DEFAULT ''`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS upload_size UInt64 DEFAULT 0`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS upload_sha256 String DEFAULT ''`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS upload_signature LowCardinality(String) DEFAULT ''`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS upload_engine LowCardinality(String) DEFAULT ''`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS upload_dest String DEFAULT ''`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS upload_action LowCardinality(String) DEFAULT ''`,
	];
}

export default async function AddRaspUploadColumnsMigration(databaseConfigId?: string) {
	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries: raspUploadColumnQueries() });
}
