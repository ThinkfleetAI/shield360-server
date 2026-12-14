import migrationHelper from "./migration-helper";
import { connectorDataCollector } from "@/lib/platform/common";
import { getDBConfigByIdInternal, getDBConfigByUser } from "@/lib/db-config";
import {
	COLLECTOR_SCHEMA,
	allColumns,
	createTableQuery,
} from "@/lib/platform/collector/schema";
import { TENANT_COLUMN, isValidTenantId } from "@/lib/platform/collector/tenant";
import asaw from "@/utils/asaw";
import { consoleLog } from "@/utils/log";

// Typed tables for endpoint-collector data.
//
// Rows arrive through the platform's authenticated ingest route, which writes
// the tenant and the enrolled collector's id from the token rather than from
// the payload (see lib/platform/collector/ingest.ts). The DDL comes from
// lib/platform/collector/schema.ts, which is also what the ingest path maps
// reported attributes with, so the two cannot drift.
//
// Tables are ReplacingMergeTree keyed on what identifies a record, because a
// collector re-sends: usage in an overlap window, output sessions as their
// totals grow, activity when a response was lost after the platform accepted
// it. Read them with FINAL (or argMax) to see each record once.
//
// Retention follows what each record is for: spend and output are kept two
// years, time-by-application a year, fine-grained runs and machine states 90
// days, and browsing only 30.

const MIGRATION_ID = "collector-tables-tenant-scoped";

/** Suffix a pre-tenant table is moved to while its rows are carried over. */
const LEGACY_SUFFIX = "_pre_tenant";

async function resolveTenantId(databaseConfigId?: string): Promise<string> {
	const [err, dbConfig] = databaseConfigId
		? await asaw(getDBConfigByIdInternal({ id: databaseConfigId }))
		: await asaw(getDBConfigByUser(true));
	if (err || !isValidTenantId(dbConfig?.id)) {
		throw err || new Error("No database configuration to scope collector data to.");
	}
	return dbConfig.id as string;
}

/** Column names a table already has, or none when it does not exist. */
async function existingColumns(
	table: string,
	databaseConfigId?: string
): Promise<string[]> {
	const { data, err } = await connectorDataCollector(
		{
			query: `SELECT name FROM system.columns WHERE database = currentDatabase() AND table = '${table}'`,
		},
		"query",
		databaseConfigId
	);
	if (err || !Array.isArray(data)) return [];
	return data
		.map((row) => (row as { name?: unknown })?.name)
		.filter((name): name is string => typeof name === "string");
}

/**
 * Brings one table up to the tenant-scoped shape.
 *
 * A sort key's prefix cannot be changed in place, and the tenant has to lead
 * it, so an existing table is moved aside and its rows are carried into a new
 * one. Everything already collected belongs to the tenant being migrated —
 * there was only ever one writing into it — so that is what the rows are
 * stamped with.
 */
function upgradeQueries(
	table: string,
	create: string,
	present: string[],
	wanted: Set<string>,
	tenantId: string
): string[] {
	const legacy = `${table}${LEGACY_SUFFIX}`;
	const carried = present.filter(
		(column) => wanted.has(column) && column !== TENANT_COLUMN
	);
	const columnList = carried.join(", ");
	return [
		`RENAME TABLE ${table} TO ${legacy}`,
		create,
		`INSERT INTO ${table} (${columnList}, ${TENANT_COLUMN}) SELECT ${columnList}, '${tenantId}' FROM ${legacy}`,
		`DROP TABLE ${legacy}`,
	];
}

export default async function CreateCollectorTablesMigration(
	databaseConfigId?: string
) {
	const tenantId = await resolveTenantId(databaseConfigId);
	const queries: string[] = [];

	for (const schema of COLLECTOR_SCHEMA) {
		// The materialized views this migration used to create read otel_logs and
		// could not know whose device a record came from, which is why the
		// platform now writes these rows itself. Drop them before anything else,
		// so nothing keeps filling the table behind the new path.
		queries.push(`DROP VIEW IF EXISTS ${schema.table}_mv`);

		const create = createTableQuery(schema);
		const present = await existingColumns(schema.table, databaseConfigId);
		const wanted = new Set(allColumns(schema).map((column) => column.name));
		wanted.add("ingested_at");

		if (present.length && !present.includes(TENANT_COLUMN)) {
			consoleLog(
				`Collector table ${schema.table} predates tenant scoping: carrying its rows over.`
			);
			queries.push(
				...upgradeQueries(schema.table, create, present, wanted, tenantId)
			);
		} else {
			queries.push(create);
		}
	}

	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries,
	});
}
