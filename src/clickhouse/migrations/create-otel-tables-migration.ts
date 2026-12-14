import migrationHelper from "./migration-helper";
import { otelTableQueries } from "@/lib/platform/otlp/schema";

const MIGRATION_ID = "create-otel-tables";

/**
 * The OpenTelemetry tables, in every tenant's database.
 *
 * The bundled collector's exporter creates these in the one database it
 * writes to, on first write. Every other tenant is written by the platform
 * (lib/platform/otlp), which needs the tables to already be there — and an
 * exporter pointed at a self-hosted ClickHouse finds them ready rather than
 * racing the first page view to create them. Identical DDL to the exporter's,
 * `IF NOT EXISTS` throughout, so a database the exporter already populated is
 * untouched.
 */
export default async function CreateOtelTablesMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: otelTableQueries(),
	});
}
