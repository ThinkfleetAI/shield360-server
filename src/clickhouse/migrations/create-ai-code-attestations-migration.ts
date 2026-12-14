import { AI_CODE_ATTESTATIONS_DDL } from "@/lib/platform/ai-code/tables";
import migrationHelper from "./migration-helper";

// Signed provenance attestations, one per walked commit. See
// lib/platform/ai-code/attestation.ts.

export default async function CreateAiCodeAttestationsMigration(databaseConfigId?: string) {
	return await migrationHelper({
		clickhouseMigrationId: "create-ai-code-attestations",
		databaseConfigId,
		queries: [AI_CODE_ATTESTATIONS_DDL],
	});
}
