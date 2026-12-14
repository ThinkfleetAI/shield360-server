// ClickHouse side of the demo seeder: the demo project's own database, its
// schema (run by the app's migrations), and the synthetic rows.
//
// Mirrors lib/tenancy/provision.ts: one database and one user per project,
// named the same way, so the demo tenant is indistinguishable from a real one
// to the app — and to offboarding, which recognises tenant databases by name.

const { randomBytes } = require("node:crypto");

/** Same naming as lib/tenancy/provision-names.ts. */
function tenantDatabaseName(projectId) {
	return `shield360_t_${projectId.replace(/[^A-Za-z0-9]/g, "").toLowerCase()}`;
}
function tenantUserName(projectId) {
	return `t_${projectId.replace(/[^A-Za-z0-9]/g, "").toLowerCase()}`;
}

function assertSafeIdentifier(value) {
	if (!/^[a-z0-9_]{1,63}$/.test(value)) throw new Error(`Refusing to use "${value}" as a ClickHouse identifier`);
}

function adminSettings(env) {
	return {
		host: env.INIT_DB_HOST || "clickhouse",
		port: env.INIT_DB_PORT || "8123",
		username: env.INIT_DB_USERNAME || "default",
		password: env.INIT_DB_PASSWORD || "",
	};
}

/** As lib/tenancy/clickhouse-admin.ts adminURL: a host with its scheme keeps it (ClickHouse Cloud is https), a bare host is plain HTTP. */
function adminURL(admin) {
	const host = String(admin.host).trim().replace(/\/+$/, "");
	const withScheme = /^https?:\/\//i.test(host) ? host : `http://${host}`;
	return admin.port ? `${withScheme}:${admin.port}` : withScheme;
}

function client(env, database) {
	const { createClient } = require("@clickhouse/client");
	const admin = adminSettings(env);
	return createClient({
		url: adminURL(admin),
		username: admin.username,
		password: admin.password,
		database,
		clickhouse_settings: { date_time_input_format: "best_effort" },
	});
}

/**
 * Creates the demo project's database and user when they do not exist yet.
 * Returns the credentials to store on the DatabaseConfig, or null when an
 * existing config already holds working ones.
 */
async function ensureTenantDatabase(env, projectId, { hasConfig }) {
	const database = tenantDatabaseName(projectId);
	const username = tenantUserName(projectId);
	assertSafeIdentifier(database);
	assertSafeIdentifier(username);
	const admin = client(env);
	try {
		await admin.command({ query: `CREATE DATABASE IF NOT EXISTS ${database}` });
		if (hasConfig) return { database, username, password: null };
		// Same form as lib/tenancy/clickhouse-password.ts: ClickHouse Cloud wants an upper-case letter and a special character.
		const password = `Sh-${randomBytes(32).toString("hex")}`;
		await admin.command({ query: `CREATE USER OR REPLACE ${username} IDENTIFIED WITH sha256_password BY '${password}'` });
		await admin.command({ query: `GRANT SELECT, INSERT, ALTER, CREATE, DROP, TRUNCATE, OPTIMIZE, SHOW ON ${database}.* TO ${username}` });
		// SHIELD: no settings profile, quota or read login here. The seeder
		// next asks the app to migrate every tenant (runAppMigrations), and the
		// app first puts every platform tenant, this one included, under the
		// tenant limits (lib/tenancy/clickhouse-reconcile.ts). One definition
		// of the limits, in the app, rather than a copy here to drift.
		return { database, username, password };
	} finally {
		await admin.close();
	}
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Asks the running app to run its ClickHouse migrations for every tenant,
 * the demo among them (POST /api/clickhouse/migrate, cron secret). Retries
 * while another pod holds the migration lease.
 */
async function runAppMigrations(env, log) {
	const apiUrl = env.API_URL;
	if (!apiUrl) throw new Error("API_URL is needed to run the app's ClickHouse migrations (e.g. http://127.0.0.1:3000)");
	for (let attempt = 1; attempt <= 10; attempt++) {
		const response = await fetch(`${apiUrl.replace(/\/+$/, "")}/api/clickhouse/migrate`, {
			method: "POST",
			redirect: "manual",
			headers: { "content-type": "application/json", "X-CRON-JOB": env.CRON_JOB_SECRET || "true" },
		});
		if (!response.ok) throw new Error(`Migrations failed: HTTP ${response.status}`);
		const body = await response.json().catch(() => ({}));
		if (body.ran === false) {
			log(`Migrations are running elsewhere (${body.heldBy || "another pod"}); waiting…`);
			await sleep(15000);
			continue;
		}
		if (Array.isArray(body.failed) && body.failed.length) log(`Some tenants failed to migrate: ${JSON.stringify(body.failed).slice(0, 500)}`);
		return body;
	}
	throw new Error("Migrations did not run: the lease stayed held");
}

/**
 * Asks the running app to run one of its scheduled jobs now (cron secret), so
 * a screen the job fills is not empty until its next run. Best effort: a
 * failure is logged and the seed carries on.
 */
async function runAppJob(env, path, log) {
	try {
		const response = await fetch(`${env.API_URL.replace(/\/+$/, "")}${path}`, {
			method: "POST",
			redirect: "manual",
			headers: { "content-type": "application/json", "X-CRON-JOB": env.CRON_JOB_SECRET || "true" },
		});
		log(`${path}: HTTP ${response.status}`);
	} catch (error) {
		log(`${path} could not be run now (${error && error.message ? error.message : error}); its schedule will run it`);
	}
}

async function existingTables(ch) {
	const result = await ch.query({ query: "SHOW TABLES", format: "JSONEachRow" });
	const rows = await result.json();
	return new Set(rows.map((r) => r.name));
}

async function waitForTables(ch, tables, log) {
	for (let attempt = 1; attempt <= 20; attempt++) {
		const present = await existingTables(ch);
		const missing = tables.filter((t) => !present.has(t));
		if (!missing.length) return;
		log(`Waiting for tables: ${missing.join(", ")}`);
		await sleep(5000);
	}
	throw new Error("The demo database is missing tables after migrations");
}

async function columnsOf(ch, table) {
	const result = await ch.query({ query: `DESCRIBE TABLE ${table}`, format: "JSONEachRow" });
	const rows = await result.json();
	return new Set(rows.map((r) => r.name));
}

/**
 * Tables the app creates on first write rather than in its migrations, which
 * the demo writes before anything else would have. Each is the app's own DDL
 * (a test keeps them equal): here
 * lib/platform/connectors/inspection/findings.ts INSPECTION_FINDINGS_DDL.
 */
const LAZY_TABLES = {
	shield360_inspection_findings: `
	CREATE TABLE IF NOT EXISTS shield360_inspection_findings (
		database_config_id LowCardinality(String),
		scan_id String,
		connector_type LowCardinality(String),
		subject_id String,
		source LowCardinality(String),
		field LowCardinality(String),
		entity LowCardinality(String),
		severity LowCardinality(String),
		confidence Float32,
		start UInt32,
		length UInt32,
		match_hash String,
		excerpt String,
		rule_id LowCardinality(String),
		user_name String,
		host_name LowCardinality(String),
		service_name LowCardinality(String) DEFAULT '',
		found_at DateTime64(3),
		ingested_at DateTime DEFAULT now()
	) ENGINE = ReplacingMergeTree(ingested_at)
	PARTITION BY toYYYYMM(found_at)
	ORDER BY (database_config_id, entity, subject_id, match_hash, start)
	TTL toDateTime(found_at) + INTERVAL 365 DAY DELETE`,
};

/**
 * SHIELD: the logs and metrics tables. The collector creates them on a real
 * deployment; the demo writes them with no collector, so it creates them
 * here, verbatim from assets/clickhouse-init.sh (a test keeps them equal).
 */
const OTEL_TABLES = {
	otel_logs: `CREATE TABLE IF NOT EXISTS otel_logs
(
    \`Timestamp\` DateTime64(9) CODEC(Delta(8), ZSTD(1)),
    \`TimestampTime\` DateTime DEFAULT toDateTime(Timestamp),
    \`TraceId\` String CODEC(ZSTD(1)),
    \`SpanId\` String CODEC(ZSTD(1)),
    \`TraceFlags\` UInt8,
    \`SeverityText\` LowCardinality(String) CODEC(ZSTD(1)),
    \`SeverityNumber\` UInt8,
    \`ServiceName\` LowCardinality(String) CODEC(ZSTD(1)),
    \`Body\` String CODEC(ZSTD(1)),
    \`ResourceSchemaUrl\` LowCardinality(String) CODEC(ZSTD(1)),
    \`ResourceAttributes\` Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    \`ScopeSchemaUrl\` LowCardinality(String) CODEC(ZSTD(1)),
    \`ScopeName\` String CODEC(ZSTD(1)),
    \`ScopeVersion\` LowCardinality(String) CODEC(ZSTD(1)),
    \`ScopeAttributes\` Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    \`LogAttributes\` Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    INDEX idx_trace_id TraceId TYPE bloom_filter(0.001) GRANULARITY 1,
    INDEX idx_res_attr_key mapKeys(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_res_attr_value mapValues(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_scope_attr_key mapKeys(ScopeAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_scope_attr_value mapValues(ScopeAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_log_attr_key mapKeys(LogAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_log_attr_value mapValues(LogAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_body Body TYPE tokenbf_v1(32768, 3, 0) GRANULARITY 8
)
ENGINE = MergeTree
PARTITION BY toDate(TimestampTime)
PRIMARY KEY (ServiceName, TimestampTime)
ORDER BY (ServiceName, TimestampTime, Timestamp)
TTL TimestampTime + toIntervalHour(730)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`,
	otel_metrics_gauge: `CREATE TABLE IF NOT EXISTS otel_metrics_gauge
(
    \`ResourceAttributes\` Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    \`ResourceSchemaUrl\` String CODEC(ZSTD(1)),
    \`ScopeName\` String CODEC(ZSTD(1)),
    \`ScopeVersion\` String CODEC(ZSTD(1)),
    \`ScopeAttributes\` Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    \`ScopeDroppedAttrCount\` UInt32 CODEC(ZSTD(1)),
    \`ScopeSchemaUrl\` String CODEC(ZSTD(1)),
    \`ServiceName\` LowCardinality(String) CODEC(ZSTD(1)),
    \`MetricName\` String CODEC(ZSTD(1)),
    \`MetricDescription\` String CODEC(ZSTD(1)),
    \`MetricUnit\` String CODEC(ZSTD(1)),
    \`Attributes\` Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    \`StartTimeUnix\` DateTime64(9) CODEC(Delta(8), ZSTD(1)),
    \`TimeUnix\` DateTime64(9) CODEC(Delta(8), ZSTD(1)),
    \`Value\` Float64 CODEC(ZSTD(1)),
    \`Flags\` UInt32 CODEC(ZSTD(1)),
    \`Exemplars.FilteredAttributes\` Array(Map(LowCardinality(String), String)) CODEC(ZSTD(1)),
    \`Exemplars.TimeUnix\` Array(DateTime64(9)) CODEC(ZSTD(1)),
    \`Exemplars.Value\` Array(Float64) CODEC(ZSTD(1)),
    \`Exemplars.SpanId\` Array(String) CODEC(ZSTD(1)),
    \`Exemplars.TraceId\` Array(String) CODEC(ZSTD(1)),
    INDEX idx_res_attr_key mapKeys(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_res_attr_value mapValues(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_scope_attr_key mapKeys(ScopeAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_scope_attr_value mapValues(ScopeAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_attr_key mapKeys(Attributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_attr_value mapValues(Attributes) TYPE bloom_filter(0.01) GRANULARITY 1
)
ENGINE = MergeTree
PARTITION BY toDate(TimeUnix)
ORDER BY (ServiceName, MetricName, Attributes, toUnixTimestamp64Nano(TimeUnix))
TTL toDateTime(TimeUnix) + toIntervalHour(730)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`,
	otel_metrics_sum: `CREATE TABLE IF NOT EXISTS otel_metrics_sum
(
    \`ResourceAttributes\` Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    \`ResourceSchemaUrl\` String CODEC(ZSTD(1)),
    \`ScopeName\` String CODEC(ZSTD(1)),
    \`ScopeVersion\` String CODEC(ZSTD(1)),
    \`ScopeAttributes\` Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    \`ScopeDroppedAttrCount\` UInt32 CODEC(ZSTD(1)),
    \`ScopeSchemaUrl\` String CODEC(ZSTD(1)),
    \`ServiceName\` LowCardinality(String) CODEC(ZSTD(1)),
    \`MetricName\` String CODEC(ZSTD(1)),
    \`MetricDescription\` String CODEC(ZSTD(1)),
    \`MetricUnit\` String CODEC(ZSTD(1)),
    \`Attributes\` Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    \`StartTimeUnix\` DateTime64(9) CODEC(Delta(8), ZSTD(1)),
    \`TimeUnix\` DateTime64(9) CODEC(Delta(8), ZSTD(1)),
    \`Value\` Float64 CODEC(ZSTD(1)),
    \`Flags\` UInt32 CODEC(ZSTD(1)),
    \`Exemplars.FilteredAttributes\` Array(Map(LowCardinality(String), String)) CODEC(ZSTD(1)),
    \`Exemplars.TimeUnix\` Array(DateTime64(9)) CODEC(ZSTD(1)),
    \`Exemplars.Value\` Array(Float64) CODEC(ZSTD(1)),
    \`Exemplars.SpanId\` Array(String) CODEC(ZSTD(1)),
    \`Exemplars.TraceId\` Array(String) CODEC(ZSTD(1)),
    \`AggregationTemporality\` Int32 CODEC(ZSTD(1)),
    \`IsMonotonic\` Bool CODEC(Delta(1), ZSTD(1)),
    INDEX idx_res_attr_key mapKeys(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_res_attr_value mapValues(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_scope_attr_key mapKeys(ScopeAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_scope_attr_value mapValues(ScopeAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_attr_key mapKeys(Attributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_attr_value mapValues(Attributes) TYPE bloom_filter(0.01) GRANULARITY 1
)
ENGINE = MergeTree
PARTITION BY toDate(TimeUnix)
ORDER BY (ServiceName, MetricName, Attributes, toUnixTimestamp64Nano(TimeUnix))
TTL toDateTime(TimeUnix) + toIntervalHour(730)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`,
};

/** SHIELD: agent data gateway — creates the demo's business tables when missing (data-gateway.js). */
async function ensureTables(env, database, ddls) {
	assertSafeIdentifier(database);
	const ch = client(env, database);
	try {
		for (const ddl of Object.values(ddls)) await ch.command({ query: ddl });
	} finally {
		await ch.close();
	}
}

async function ensureLazyTables(env, database) {
	assertSafeIdentifier(database);
	const ch = client(env, database);
	try {
		for (const ddl of [...Object.values(LAZY_TABLES), ...Object.values(OTEL_TABLES)]) await ch.command({ query: ddl });
	} finally {
		await ch.close();
	}
}

/**
 * Empties the seeded tables and fills them again. Only ever pointed at the
 * demo project's own database (the caller checks the name), so truncating
 * cannot touch anybody else's telemetry.
 */
async function loadTelemetry(env, database, tablesToRows, log) {
	assertSafeIdentifier(database);
	const ch = client(env, database);
	try {
		const present = await existingTables(ch);
		const summary = {};
		for (const [table, rows] of Object.entries(tablesToRows)) {
			assertSafeIdentifier(table);
			if (!present.has(table)) {
				log(`Skipping ${table}: the table does not exist in this version`);
				continue;
			}
			const columns = await columnsOf(ch, table);
			const dropped = new Set();
			const filtered = rows.map((row) => {
				const out = {};
				for (const [key, value] of Object.entries(row)) {
					if (columns.has(key)) out[key] = value;
					else dropped.add(key);
				}
				return out;
			});
			if (dropped.size) log(`${table}: no column for ${Array.from(dropped).join(", ")} (left out)`);
			await ch.command({ query: `TRUNCATE TABLE IF EXISTS ${table}` });
			for (let i = 0; i < filtered.length; i += 5000) {
				await ch.insert({ table, values: filtered.slice(i, i + 5000), format: "JSONEachRow" });
			}
			summary[table] = filtered.length;
		}
		return summary;
	} finally {
		await ch.close();
	}
}

/**
 * Adds rows to the demo's tables without emptying them (the live trickle).
 * Keys a table does not have are left out, and a table that does not exist
 * yet is skipped, as loadTelemetry does.
 */
async function appendRows(env, database, tablesToRows) {
	assertSafeIdentifier(database);
	const ch = client(env, database);
	try {
		const present = await existingTables(ch);
		const summary = {};
		for (const [table, rows] of Object.entries(tablesToRows)) {
			assertSafeIdentifier(table);
			if (!rows.length || !present.has(table)) continue;
			const columns = await columnsOf(ch, table);
			const values = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => columns.has(key))));
			await ch.insert({ table, values, format: "JSONEachRow" });
			summary[table] = values.length;
		}
		return summary;
	} finally {
		await ch.close();
	}
}

/** Runs one read against the demo's database. */
async function queryRows(env, database, query) {
	assertSafeIdentifier(database);
	const ch = client(env, database);
	try {
		const result = await ch.query({ query, format: "JSONEachRow" });
		return await result.json();
	} finally {
		await ch.close();
	}
}

/** Adds list prices for the demo's models where Manage Models has none, so nothing shows as unpriced. */
async function ensurePrices(env, database, priceRows, log) {
	const ch = client(env, database);
	try {
		const present = await existingTables(ch);
		if (!present.has("shield360_provider_models")) return 0;
		const result = await ch.query({ query: "SELECT DISTINCT model_id FROM shield360_provider_models WHERE input_price_per_m_token > 0 OR output_price_per_m_token > 0", format: "JSONEachRow" });
		const priced = new Set((await result.json()).map((r) => r.model_id));
		const missing = priceRows.filter((r) => !priced.has(r.model_id));
		if (missing.length) {
			await ch.insert({ table: "shield360_provider_models", values: missing, format: "JSONEachRow" });
			log(`Priced ${missing.length} demo models: ${missing.map((m) => m.model_id).join(", ")}`);
		}
		return missing.length;
	} finally {
		await ch.close();
	}
}

module.exports = {
	OTEL_TABLES,
	// SHIELD: agent data gateway.
	ensureTables,
	tenantDatabaseName,
	tenantUserName,
	adminSettings,
	adminURL,
	ensureTenantDatabase,
	runAppMigrations,
	runAppJob,
	waitForTables: async (env, database, tables, log) => {
		const ch = client(env, database);
		try {
			await waitForTables(ch, tables, log);
		} finally {
			await ch.close();
		}
	},
	loadTelemetry,
	LAZY_TABLES,
	ensureLazyTables,
	appendRows,
	queryRows,
	ensurePrices,
};
