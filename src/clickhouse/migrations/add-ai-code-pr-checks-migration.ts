import { AI_CODE_SETTINGS_TABLE } from "@/lib/platform/ai-code/tables";
import migrationHelper from "./migration-helper";

// Whether the repository walk comments on open pull requests. Off by default:
// writing to a customer's repository is a choice a person makes.

export default async function AddAiCodePrChecksMigration(databaseConfigId?: string) {
	return await migrationHelper({
		clickhouseMigrationId: "add-ai-code-pr-checks",
		databaseConfigId,
		queries: [`ALTER TABLE ${AI_CODE_SETTINGS_TABLE} ADD COLUMN IF NOT EXISTS pr_checks UInt8 DEFAULT 0`],
	});
}
