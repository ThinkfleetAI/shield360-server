// Which tenant the bundled collector actually writes for.
//
// The platform runs one OpenTelemetry Collector, and its ClickHouse exporter is
// configured once, at start, with the INIT_DB_* database — the one the seed
// binds to the platform's own project. In the cloud edition every other
// tenant is provisioned its own database, because the database is the
// isolation boundary: a query is scoped by the connection it runs on, not by a
// predicate somebody has to remember.
//
// So telemetry passed through to the collector lands in exactly one place,
// and an entrance that accepts any tenant's data and forwards it would put
// every customer's spans into the platform project's database. The check here
// is how an entrance decides: a credential whose database IS the bundled
// collector's is passed through; any other tenant's telemetry is written by
// the platform into that tenant's own database (lib/platform/otlp).

type DatabaseTarget = { host: string; port: string; database: string };

/** Whether this database config is the one the bundled collector writes to. */
export function isBundledCollectorDatabase(
	config: DatabaseTarget,
	env: Record<string, string | undefined> = process.env
): boolean {
	const host = env.INIT_DB_HOST;
	if (!host) return false;
	if (config.host !== host) return false;
	if (config.database !== (env.INIT_DB_DATABASE || "default")) return false;
	// The seed records the port it was given; compare it when there is one.
	if (env.INIT_DB_PORT && config.port !== env.INIT_DB_PORT) return false;
	return true;
}
