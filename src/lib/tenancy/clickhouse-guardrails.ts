// SHIELD: the limits a platform-provisioned tenant's ClickHouse logins run under.
//
// Every tenant shares one server, so one tenant's runaway query, or a gap in
// the dashboard SQL checks, must not take the server or anybody else's data
// with it. Grants keep each login to its own database; this module adds the
// rest, as SQL the platform's ClickHouse administrator runs:
//
// - `shield360_tenant`, the settings profile of the tenant's own login (the
//   one migrations, ingest and the intelligence jobs use): per-query memory,
//   time and rows-read caps and a ceiling on concurrent queries. Each setting
//   carries a MIN 1 / MAX constraint, so a query can lower a cap but neither
//   raise it nor set 0, which ClickHouse reads as "unlimited".
// - `shield360_tenant_read`, the profile of the tenant's SELECT-only login
//   (read-credentials.ts), with tighter time and row caps.
// - `<user>_quota`, one quota per tenant shared by both its logins: SELECTs,
//   query time, rows read and rows returned per minute. Inserts are not
//   counted against the SELECT budget, so ingest keeps flowing when a
//   dashboard storm uses it up.
//
// Nothing here names a host. The caller hands in a way to run statements as
// the administrator of whichever server the tenant lives on, so a second
// ClickHouse server (the free tier) is configured by the same code.
//
// Every statement is idempotent and safe to run on every deploy: profiles and
// quotas are created if missing and then set to the configured values, users
// are only ever altered. CREATE ... OR REPLACE is avoided on purpose: users
// refer to profiles and quotas by id, and replacing one would orphan them.

/** Settings profile for a tenant's own (read-write) login. */
export const TENANT_PROFILE = "shield360_tenant";
/** Settings profile for a tenant's SELECT-only login. */
export const TENANT_READ_PROFILE = "shield360_tenant_read";

const IDENTIFIER = /^[a-z0-9_]{1,63}$/;

/** Identifiers are interpolated into DDL, so nothing else may ever reach it. */
export function assertSafeIdentifier(value: string): void {
	if (!IDENTIFIER.test(value)) {
		throw new Error(`Refusing to use "${value}" as a ClickHouse identifier`);
	}
}

/** The quota shared by a tenant's logins, named after its read-write login. */
export function tenantQuotaName(username: string): string {
	return `${username}_quota`;
}

/** Runs one statement as the ClickHouse administrator of the tenant's server. */
export type ClickHouseAdminRunner = (statement: string) => Promise<void>;

export type TenantClickHouseLimits = {
	/** Per query, both logins. */
	maxMemoryBytes: number;
	/** Per user, both logins: statements in flight at once. */
	maxConcurrentQueries: number;
	/** The read-write login: migrations, ingest, intelligence jobs, exports. */
	readWrite: { maxExecutionSeconds: number; maxRowsToRead: number };
	/** The SELECT-only login: dashboards and telemetry reads. */
	read: { maxExecutionSeconds: number; maxRowsToRead: number; maxResultRows: number };
	/** Per tenant per minute, shared by both logins. 0 leaves that counter unlimited. */
	quota: {
		selects: number;
		executionSeconds: number;
		readRows: number;
		resultRows: number;
	};
};

type Env = Record<string, string | undefined>;

function positive(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Like `positive`, but "0" is allowed and means "no limit on this counter". */
function quotaValue(value: string | undefined, fallback: number): number {
	if (value?.trim() === "0") return 0;
	return positive(value, fallback);
}

/**
 * The limits, from the environment.
 *
 * Every cap is at least what the app itself asks for on a query (the OpenPlait
 * and dashboard limits read the same variables). A constraint below the app's
 * own setting would make ClickHouse refuse every such query, so raising one of
 * those variables raises the matching cap with it.
 *
 * Defaults, and why:
 * - memory 3 GB per query: what QA's server allows any query (6 GiB pod);
 *   production allows 6 GB to its administrator.
 * - read-write time 30 min: the offboarding export streams whole tables on
 *   this login for up to 30 minutes (lib/offboarding/clickhouse.ts).
 * - read-write rows 20 billion: a backstop that whole-table exports and
 *   INSERT ... SELECT migrations stay far below; it exists so the cap cannot
 *   be set to 0.
 * - concurrency 64: each app process pools up to 20 connections per tenant
 *   (CLICKHOUSE_POOL_MAX) and production runs two pods plus job processes.
 * - read time 5 min, rows 1 billion, result 10 million: OpenPlait reads ask for
 *   60 s, 100 million rows and 100 000 results; trace reads on the direct
 *   client ask for nothing and get these.
 * - quota per minute: 6000 SELECTs (a 20-widget dashboard is 20; the hourly AI
 *   inventory scan about 25), 1800 s of query time (30 queries running all
 *   minute), 10 billion rows read and 500 million returned (exports).
 */
export function tenantClickHouseLimits(env: Env = process.env): TenantClickHouseLimits {
	const openplaitSeconds = Math.ceil(positive(env.OPENPLAIT_CLICKHOUSE_QUERY_TIMEOUT_MS, 60_000) / 1000);
	const openplaitRows = positive(env.OPENPLAIT_CLICKHOUSE_MAX_ROWS_TO_READ, 100_000_000);
	const openplaitResult = positive(env.OPENPLAIT_CLICKHOUSE_MAX_RESULT_ROWS, 100_000);
	const widgetMemory = positive(env.SHIELD360_WIDGET_QUERY_MAX_MEMORY_BYTES, 2_000_000_000);

	const readWriteSeconds = Math.max(positive(env.SHIELD360_CH_TENANT_MAX_EXECUTION_SECONDS, 1800), openplaitSeconds);
	const readWriteRows = Math.max(positive(env.SHIELD360_CH_TENANT_MAX_ROWS_TO_READ, 20_000_000_000), openplaitRows);
	return {
		maxMemoryBytes: Math.max(positive(env.SHIELD360_CH_TENANT_MAX_MEMORY_BYTES, 3_000_000_000), widgetMemory),
		maxConcurrentQueries: positive(env.SHIELD360_CH_TENANT_MAX_CONCURRENT_QUERIES, 64),
		readWrite: { maxExecutionSeconds: readWriteSeconds, maxRowsToRead: readWriteRows },
		read: {
			maxExecutionSeconds: Math.max(positive(env.SHIELD360_CH_TENANT_READ_MAX_EXECUTION_SECONDS, 300), openplaitSeconds),
			maxRowsToRead: Math.max(positive(env.SHIELD360_CH_TENANT_READ_MAX_ROWS_TO_READ, 1_000_000_000), openplaitRows),
			maxResultRows: Math.max(positive(env.SHIELD360_CH_TENANT_READ_MAX_RESULT_ROWS, 10_000_000), openplaitResult),
		},
		quota: {
			selects: quotaValue(env.SHIELD360_CH_TENANT_QUOTA_SELECTS_PER_MINUTE, 6000),
			executionSeconds: quotaValue(env.SHIELD360_CH_TENANT_QUOTA_EXECUTION_SECONDS_PER_MINUTE, 1800),
			readRows: quotaValue(env.SHIELD360_CH_TENANT_QUOTA_READ_ROWS_PER_MINUTE, 10_000_000_000),
			resultRows: quotaValue(env.SHIELD360_CH_TENANT_QUOTA_RESULT_ROWS_PER_MINUTE, 500_000_000),
		},
	};
}

/**
 * SHIELD: a read whose client has gone (the browser gave up, the 150 s client
 * timeout fired, a page's own deadline aborted) is stopped on the server rather
 * than run to the profile's cap for nobody. Only the `default` profile set this,
 * and tenant logins do not inherit it: on 2026-11-10 abandoned trace reads ran
 * for up to 7.7 minutes and starved every Telemetry page behind them.
 */
const CANCEL_ABANDONED_READS = "cancel_http_readonly_queries_on_client_close = 1";

/** `name = v MIN 1 MAX v`: lowerable by a query, never raised and never 0. */
function capped(name: string, value: number): string {
	return `${name} = ${value} MIN 1 MAX ${value}`;
}

/** The two settings profiles, created if missing and then set. */
export function tenantProfileStatements(limits: TenantClickHouseLimits): string[] {
	const shared = [
		capped("max_memory_usage", limits.maxMemoryBytes),
		capped("max_concurrent_queries_for_user", limits.maxConcurrentQueries),
		CANCEL_ABANDONED_READS,
	];
	const readWrite = [
		...shared,
		capped("max_execution_time", limits.readWrite.maxExecutionSeconds),
		capped("max_rows_to_read", limits.readWrite.maxRowsToRead),
	].join(", ");
	// No `readonly`: every read the app sends carries readonly=1, and a login
	// whose profile already sets readonly refuses that ("Cannot modify
	// 'readonly' setting in readonly mode"). The read login is held to SELECT
	// by its grants instead.
	const read = [
		...shared,
		capped("max_execution_time", limits.read.maxExecutionSeconds),
		capped("max_rows_to_read", limits.read.maxRowsToRead),
		capped("max_result_rows", limits.read.maxResultRows),
	].join(", ");
	return [
		`CREATE SETTINGS PROFILE IF NOT EXISTS ${TENANT_PROFILE} SETTINGS ${readWrite}`,
		`ALTER SETTINGS PROFILE ${TENANT_PROFILE} SETTINGS ${readWrite}`,
		`CREATE SETTINGS PROFILE IF NOT EXISTS ${TENANT_READ_PROFILE} SETTINGS ${read}`,
		`ALTER SETTINGS PROFILE ${TENANT_READ_PROFILE} SETTINGS ${read}`,
	];
}

function quotaLimits(limits: TenantClickHouseLimits): string | null {
	const parts = [
		limits.quota.selects ? `query_selects = ${limits.quota.selects}` : "",
		limits.quota.executionSeconds ? `execution_time = ${limits.quota.executionSeconds}` : "",
		limits.quota.readRows ? `read_rows = ${limits.quota.readRows}` : "",
		limits.quota.resultRows ? `result_rows = ${limits.quota.resultRows}` : "",
	].filter(Boolean);
	return parts.length ? parts.join(", ") : null;
}

export type TenantLogins = {
	/** The tenant's own read-write login. */
	username: string;
	/** Its SELECT-only login, when it has one. */
	readUsername?: string | null;
};

/**
 * Put a tenant's existing logins under the profiles and its quota.
 *
 * ALTER USER ... SETTINGS PROFILE leaves the password and grants alone, so
 * this is what brings a login created before these limits existed under
 * them. Both logins must exist already.
 */
export function tenantLoginStatements(logins: TenantLogins, limits: TenantClickHouseLimits): string[] {
	assertSafeIdentifier(logins.username);
	if (logins.readUsername) assertSafeIdentifier(logins.readUsername);
	const statements = [`ALTER USER ${logins.username} SETTINGS PROFILE '${TENANT_PROFILE}'`];
	if (logins.readUsername) {
		statements.push(`ALTER USER ${logins.readUsername} SETTINGS PROFILE '${TENANT_READ_PROFILE}'`);
	}
	const quota = tenantQuotaName(logins.username);
	assertSafeIdentifier(quota);
	const holders = [logins.username, logins.readUsername].filter(Boolean).join(", ");
	const max = quotaLimits(limits);
	if (max) {
		const interval = `FOR INTERVAL 1 minute MAX ${max}`;
		statements.push(`CREATE QUOTA IF NOT EXISTS ${quota} ${interval} TO ${holders}`);
		statements.push(`ALTER QUOTA ${quota} ${interval} TO ${holders}`);
	} else {
		statements.push(`DROP QUOTA IF EXISTS ${quota}`);
	}
	return statements;
}

/** Statements that remove what tenantLoginStatements added, for offboarding. */
export function tenantGuardrailDropStatements(logins: TenantLogins): string[] {
	assertSafeIdentifier(logins.username);
	const statements = [`DROP QUOTA IF EXISTS ${tenantQuotaName(logins.username)}`];
	if (logins.readUsername) {
		assertSafeIdentifier(logins.readUsername);
		statements.push(`DROP USER IF EXISTS ${logins.readUsername}`);
	}
	// SHIELD: the background login and its quota (backgroundLoginStatements).
	const background = tenantBackgroundUserName(logins.username);
	assertSafeIdentifier(background);
	statements.push(`DROP QUOTA IF EXISTS ${tenantBackgroundQuotaName(logins.username)}`);
	statements.push(`DROP USER IF EXISTS ${background}`);
	return statements;
}

// ---------------------------------------------------------------------------
// SHIELD: the background login — the span rollup backfill and background
// telemetry queries. Its own settings profile (two threads, a lower memory
// cap, two queries at a time) and its own quota, so background work can never
// use up the tenant quota that ingest, dashboards and the Telemetry pages
// share, nor the CPU they need.

/** Settings profile of a tenant's background login. */
export const TENANT_BACKGROUND_PROFILE = "shield360_tenant_background";

export function tenantBackgroundUserName(username: string): string {
	return `${username}_bg`;
}

export function tenantBackgroundQuotaName(username: string): string {
	return `${username}_bg_quota`;
}

export type BackgroundClickHouseLimits = {
	maxMemoryBytes: number;
	maxThreads: number;
	maxConcurrentQueries: number;
	maxExecutionSeconds: number;
	maxRowsToRead: number;
	/** Per tenant per minute, background work only. */
	quota: { selects: number; executionSeconds: number; readRows: number };
};

export function backgroundClickHouseLimits(env: Env = process.env): BackgroundClickHouseLimits {
	const tenant = tenantClickHouseLimits(env);
	return {
		maxMemoryBytes: Math.min(positive(env.SHIELD360_CH_BACKGROUND_MAX_MEMORY_BYTES, 1_500_000_000), tenant.maxMemoryBytes),
		maxThreads: positive(env.SHIELD360_CH_BACKGROUND_MAX_THREADS, 2),
		maxConcurrentQueries: positive(env.SHIELD360_CH_BACKGROUND_MAX_CONCURRENT_QUERIES, 2),
		maxExecutionSeconds: positive(env.SHIELD360_CH_BACKGROUND_MAX_EXECUTION_SECONDS, 1800),
		maxRowsToRead: tenant.readWrite.maxRowsToRead,
		quota: {
			selects: quotaValue(env.SHIELD360_CH_BACKGROUND_QUOTA_SELECTS_PER_MINUTE, 600),
			executionSeconds: quotaValue(env.SHIELD360_CH_BACKGROUND_QUOTA_EXECUTION_SECONDS_PER_MINUTE, 300),
			readRows: quotaValue(env.SHIELD360_CH_BACKGROUND_QUOTA_READ_ROWS_PER_MINUTE, 2_000_000_000),
		},
	};
}

/** The background profile, created if missing and then set. */
export function backgroundProfileStatements(limits: BackgroundClickHouseLimits): string[] {
	const settings = [
		capped("max_memory_usage", limits.maxMemoryBytes),
		capped("max_threads", limits.maxThreads),
		capped("max_concurrent_queries_for_user", limits.maxConcurrentQueries),
		capped("max_execution_time", limits.maxExecutionSeconds),
		capped("max_rows_to_read", limits.maxRowsToRead),
		CANCEL_ABANDONED_READS,
	].join(", ");
	return [
		`CREATE SETTINGS PROFILE IF NOT EXISTS ${TENANT_BACKGROUND_PROFILE} SETTINGS ${settings}`,
		`ALTER SETTINGS PROFILE ${TENANT_BACKGROUND_PROFILE} SETTINGS ${settings}`,
	];
}

/** Put a tenant's background login under its profile and its own quota. */
export function backgroundLoginStatements(username: string, limits: BackgroundClickHouseLimits): string[] {
	assertSafeIdentifier(username);
	const background = tenantBackgroundUserName(username);
	const quota = tenantBackgroundQuotaName(username);
	assertSafeIdentifier(background);
	assertSafeIdentifier(quota);
	const parts = [
		limits.quota.selects ? `query_selects = ${limits.quota.selects}` : "",
		limits.quota.executionSeconds ? `execution_time = ${limits.quota.executionSeconds}` : "",
		limits.quota.readRows ? `read_rows = ${limits.quota.readRows}` : "",
	].filter(Boolean);
	const statements = [`ALTER USER ${background} SETTINGS PROFILE '${TENANT_BACKGROUND_PROFILE}'`];
	if (parts.length) {
		const interval = `FOR INTERVAL 1 minute MAX ${parts.join(", ")}`;
		statements.push(`CREATE QUOTA IF NOT EXISTS ${quota} ${interval} TO ${background}`);
		statements.push(`ALTER QUOTA ${quota} ${interval} TO ${background}`);
	} else {
		statements.push(`DROP QUOTA IF EXISTS ${quota}`);
	}
	return statements;
}

/** Create or update the server-wide tenant profiles. */
export async function ensureTenantProfiles(
	run: ClickHouseAdminRunner,
	limits: TenantClickHouseLimits = tenantClickHouseLimits()
): Promise<void> {
	for (const statement of tenantProfileStatements(limits)) await run(statement);
}

/** Put one tenant's logins under the profiles and its quota. */
export async function applyTenantLimits(
	run: ClickHouseAdminRunner,
	logins: TenantLogins,
	limits: TenantClickHouseLimits = tenantClickHouseLimits()
): Promise<void> {
	for (const statement of tenantLoginStatements(logins, limits)) await run(statement);
}
