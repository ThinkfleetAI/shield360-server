import prisma from "@/lib/prisma";
import { isCloudEdition } from "@/lib/edition";
import { tenantDatabaseName } from "@/lib/tenancy/provision-names";
import { tierForHost } from "@/lib/tenancy/clickhouse-admin";
import type { ClickHouseTarget } from "@/lib/offboarding/clickhouse";

// Which ClickHouse databases hold an organisation's telemetry, and what may be
// done to each.
//
// The hierarchy is organisation → project → database config, and a config
// names a ClickHouse database. Several configs (one per environment) can name
// the same database, so the unit here is the database, not the config.
//
// The question that matters is whether a database is the organisation's
// *alone*. The OpenTelemetry tables carry no tenant column: whoever can read
// the database reads all of it. So a database is only exported whole, cleared
// or dropped when no config outside the organisation names a database of that
// name — on any host, which is deliberately conservative: two hosts that are
// really one server behind different names must not fool the check. A shared
// database is only ever touched row by row, in the tables that carry the
// tenant column, and everything else in it is left alone and reported.

export type Disposal =
	/** A tenant database the cloud platform created for one of this organisation's projects. */
	| "drop"
	/** A database only this organisation uses, but that the platform did not create. */
	| "truncate"
	/** A database other organisations use too: only rows carrying this organisation's configs. */
	| "rows"
	/** Never touched: a system database, or the platform's own. */
	| "skip";

export type OrganisationDatabase = {
	/** host:port/database, for reports. */
	key: string;
	database: string;
	/** One of the organisation's configs on it, used to connect. */
	target: ClickHouseTarget;
	configIds: string[];
	projectIds: string[];
	/** No config outside the organisation names a database of this name. */
	exclusive: boolean;
	disposal: Disposal;
	reason: string;
};

/** Databases no organisation ever owns, whatever a config says. */
const SYSTEM_DATABASES = new Set(["system", "default", "information_schema", "INFORMATION_SCHEMA"]);

/** A ClickHouse identifier we will interpolate into DDL. Nothing else is. */
export const SAFE_IDENTIFIER = /^[A-Za-z0-9_]{1,128}$/;

function protectedDatabases(): Set<string> {
	const names = new Set(SYSTEM_DATABASES);
	if (isCloudEdition()) {
		// The platform's own database in the cloud: every tenant is isolated
		// *from* it, and it is never one customer's to take away.
		names.add(process.env.INIT_DB_DATABASE || "default");
		names.add("shield360");
	}
	return names;
}

type ConfigRow = {
	id: string;
	host: string;
	port: string;
	database: string;
	username: string;
	password: string | null;
	query: string | null;
	projectId: string | null;
};

export async function organisationDatabases(organisationId: string): Promise<OrganisationDatabase[]> {
	const configs = (await prisma.databaseConfig.findMany({
		where: { project: { organisationId } },
		select: { id: true, host: true, port: true, database: true, username: true, password: true, query: true, projectId: true },
		orderBy: { createdAt: "asc" },
	})) as ConfigRow[];

	const groups = new Map<string, ConfigRow[]>();
	for (const config of configs) {
		const key = `${config.host.toLowerCase()}:${config.port}/${config.database}`;
		groups.set(key, [...(groups.get(key) || []), config]);
	}

	const orgConfigIds = configs.map((c) => c.id);
	const protectedNames = protectedDatabases();
	const out: OrganisationDatabase[] = [];

	for (const [key, rows] of Array.from(groups.entries())) {
		const first = rows[0];
		const database = first.database;
		const projectIds = Array.from(new Set(rows.map((r) => r.projectId).filter((p): p is string => !!p)));
		const foreign = await prisma.databaseConfig.count({
			where: { database, id: { notIn: orgConfigIds } },
		});
		const exclusive = foreign === 0;
		const target: ClickHouseTarget = {
			host: first.host,
			port: first.port,
			database,
			username: first.username,
			password: first.password,
			query: first.query,
		};
		const base = { key, database, target, configIds: rows.map((r) => r.id), projectIds, exclusive };

		if (!SAFE_IDENTIFIER.test(database) || protectedNames.has(database)) {
			out.push({ ...base, disposal: "skip", reason: "protected-database" });
			continue;
		}
		if (!exclusive) {
			out.push({ ...base, disposal: "rows", reason: "shared-with-another-organisation" });
			continue;
		}
		// SHIELD: plans — on either platform server (paid or free).
		const platformCreated =
			tierForHost(first.host, first.port) !== null &&
			projectIds.some((projectId) => tenantDatabaseName(projectId) === database);
		if (platformCreated) {
			out.push({ ...base, disposal: "drop", reason: "tenant-database" });
		} else {
			out.push({ ...base, disposal: "truncate", reason: "exclusive-database" });
		}
	}
	return out;
}
