import migrationHelper from "./migration-helper";
import { HOST_SERVICES_DDL, SERVICE_CONNECTIONS_DDL } from "@/lib/apm/ebpf-schema";

const MIGRATION_ID = "create-service-map-tables";

/**
 * SHIELD: service map from the host (eBPF layer 1) — the services each
 * controller saw on its host and their connections (lib/apm/ebpf-schema.ts).
 * Metadata only: nothing existing is read.
 */
export default async function CreateServiceMapTablesMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [HOST_SERVICES_DDL, SERVICE_CONNECTIONS_DDL],
	});
}
