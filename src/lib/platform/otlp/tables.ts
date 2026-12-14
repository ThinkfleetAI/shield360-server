import { REQUIRED_OTEL_TABLES } from "./schema";

// Whether a database can actually take telemetry.
//
// The tables are created by a migration, and migrations have been wrong in
// ways that looked like success. Provisioning asks this on the way out so a
// tenant that cannot receive a span fails at sign-up, in front of an operator,
// rather than at the customer's first login in front of an empty page.

/** The OpenTelemetry tables `databaseConfigId`'s database is missing. */
export async function missingOtelTables(databaseConfigId: string): Promise<string[]> {
	// Imported here rather than at the top so the tenancy module that calls
	// this stays free of the session stack that common.ts pulls in.
	const { connectorDataCollector } = await import("@/lib/platform/common");
	const names = REQUIRED_OTEL_TABLES.map((name) => `'${name}'`).join(", ");
	const { err, data } = await connectorDataCollector(
		{
			query: `SELECT name FROM system.tables WHERE database = currentDatabase() AND name IN (${names})`,
		},
		"query",
		databaseConfigId
	);
	if (err) throw new Error(typeof err === "string" ? err : "Could not list the database's tables.");
	const present = new Set((data as Array<{ name: string }>).map((row) => row.name));
	return REQUIRED_OTEL_TABLES.filter((name) => !present.has(name));
}
