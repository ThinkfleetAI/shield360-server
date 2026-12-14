import "server-only";

import { consoleLog } from "@/utils/log";
import { assertSafeIdentifier } from "@/lib/tenancy/clickhouse-guardrails";
import {
	queryClickHouseAdmin,
	withClickHouseAdmin,
	type ClickHouseAdminConnection,
} from "@/lib/tenancy/clickhouse-admin";

// SHIELD: copying one tenant database's rows from one ClickHouse server to
// another: the move to ClickHouse Cloud (server-move.ts) and an upgrade's
// move to the paid server (retarget.ts, SHIELD360_UPGRADE_COPY_DATA).
//
// The caller has already pointed the config at the target and built the
// schema there with the app's own migrations, so the source is no longer
// written to and every materialized view exists on the target. That decides
// how each table is copied:
//
// - Tables a materialized view writes to (span rollups, the trace index,
//   attribute keys) are not copied. Inserting the base rows on the target
//   fires the views, which rebuild them; copying them as well would count
//   every row twice.
// - Everything else is pushed by the source, server to server, into a
//   staging table on the target, counted, and only then inserted into the
//   real table, where the views fire once. A copy that fails part way leaves
//   only a staging table, dropped and made again on the next run.
// - A ledger on the target (shield360_move.ledger) records each finished
//   table, so a rerun never copies one twice.
//
// Only columns both sides have and the target accepts on insert are copied
// (not MATERIALIZED or ALIAS ones, which the target computes itself).

export const MOVE_DATABASE = "shield360_move";
const LEDGER = `${MOVE_DATABASE}.ledger`;
const COPY_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const NOT_COPIED_ENGINES = ["View", "MaterializedView", "LiveView", "WindowView", "Dictionary"];

export type TableCopy = { table: string; rows: number } | { table: string; skipped: string };

/** Where the source reaches the target over the native protocol. */
export type NativeEndpoint = { host: string; port: number; secure: boolean };

type Env = Record<string, string | undefined>;

/**
 * The target's native endpoint: TLS on 9440 when the target is reached over
 * HTTPS (ClickHouse Cloud), plain 9000 otherwise. Overridable for a server
 * that listens elsewhere.
 */
export function nativeEndpointFor(target: ClickHouseAdminConnection, env: Env = process.env): NativeEndpoint {
	const secure = /^https:\/\//i.test(String(target.host).trim());
	const host = String(target.host).trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/+$/, "").replace(/:\d+$/, "");
	const port = Number(env.SHIELD360_CLICKHOUSE_MOVE_NATIVE_PORT) || (secure ? 9440 : 9000);
	return { host, port, secure };
}

/**
 * SHIELD: self-hosted ClickHouse — whether the copy is pushed by the source
 * (the default: the source reaches the target) or pulled by the target
 * (SHIELD360_CLICKHOUSE_COPY_MODE=pull). Pull is for a target the source
 * cannot reach, as when ClickHouse Cloud is moved back into the cluster:
 * the in-cluster server reads Cloud over native TLS through the NAT, which
 * Cloud's IP access list already allows.
 */
export function copyMode(env: Env = process.env): "push" | "pull" {
	return String(env.SHIELD360_CLICKHOUSE_COPY_MODE || "").trim().toLowerCase() === "pull" ? "pull" : "push";
}

/** The statement the target runs to pull one table from the source into its staging table. */
export function pullStatement(input: {
	database: string;
	table: string;
	staging: string;
	columns: string[];
	endpoint: NativeEndpoint;
	source: ClickHouseAdminConnection;
}): string {
	const fn = input.endpoint.secure ? "remoteSecure" : "remote";
	const columns = input.columns.map(quoteIdentifier).join(", ");
	// The password is an argument of remote()/remoteSecure(), which ClickHouse
	// masks in its own query log; it is never written anywhere by this code.
	return (
		`INSERT INTO ${MOVE_DATABASE}.${quoteIdentifier(input.staging)} (${columns}) ` +
		`SELECT ${columns} FROM ${fn}(${quoteString(`${input.endpoint.host}:${input.endpoint.port}`)}, ` +
		`${quoteString(input.database)}, ${quoteString(input.table)}, ` +
		`${quoteString(input.source.username)}, ${quoteString(input.source.password)}) ` +
		`SETTINGS max_execution_time = 0`
	);
}

/** A column or table name, quoted for ClickHouse (OTel columns carry dots: `Events.Timestamp`). */
export function quoteIdentifier(name: string): string {
	return "`" + String(name).replace(/\\/g, "\\\\").replace(/`/g, "\\`") + "`";
}

const quoteString = (value: string) => "'" + String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";

/** The tables a materialized view writes to, from the views' CREATE statements. */
export function viewTargets(views: { create_table_query: string }[], database: string): Set<string> {
	const targets = new Set<string>();
	for (const view of views) {
		const match = /\sTO\s+(?:`?([\w]+)`?\.)?`?([\w.]+)`?/i.exec(view.create_table_query || "");
		if (!match) continue;
		const [, db, table] = match;
		if (!db || db === database) targets.add(table);
	}
	return targets;
}

/** The statement the source runs to push one table into the target's staging table. */
export function pushStatement(input: {
	database: string;
	table: string;
	staging: string;
	columns: string[];
	endpoint: NativeEndpoint;
	target: ClickHouseAdminConnection;
}): string {
	const fn = input.endpoint.secure ? "remoteSecure" : "remote";
	const columns = input.columns.map(quoteIdentifier).join(", ");
	// The password is an argument of remote()/remoteSecure(), which ClickHouse
	// masks in its own query log; it is never written anywhere by this code.
	return (
		`INSERT INTO FUNCTION ${fn}(${quoteString(`${input.endpoint.host}:${input.endpoint.port}`)}, ` +
		`${quoteString(MOVE_DATABASE)}, ${quoteString(input.staging)}, ` +
		`${quoteString(input.target.username)}, ${quoteString(input.target.password)}) (${columns}) ` +
		`SELECT ${columns} FROM ${input.database}.${quoteIdentifier(input.table)} ` +
		`SETTINGS insert_distributed_sync = 1, max_execution_time = 0`
	);
}

/** The staging table for one tenant table: in the move database, never in the tenant's own. */
/**
 * The staging table: only the copied columns, with the target's types, as a
 * plain MergeTree. Not `AS <table>`, which carries over the primary key,
 * skip indexes, projections and TTL; and a Replacing or Summing staging
 * table would merge rows while they are counted.
 */
export function stagingStatement(stagingRef: string, columns: { name: string; type: string }[]): string {
	const definitions = columns.map((c) => `${quoteIdentifier(c.name)} ${c.type}`).join(", ");
	return `CREATE TABLE ${stagingRef} (${definitions}) ENGINE = MergeTree ORDER BY tuple()`;
}

export function stagingName(database: string, table: string): string {
	return `${database}__${table}`.replace(/[^A-Za-z0-9_]/g, "_");
}

async function count(server: ClickHouseAdminConnection, from: string): Promise<number> {
	const rows = await queryClickHouseAdmin<{ n: string }>(server, `SELECT count() AS n FROM ${from}`);
	return Number(rows[0]?.n ?? 0);
}

/**
 * Copy every row of `database` on `source` into the same database on
 * `target`. Idempotent per table. Throws on the first table that fails, so
 * the caller reports it and a rerun carries on from there.
 */
export async function copyTenantDatabase(
	source: ClickHouseAdminConnection,
	target: ClickHouseAdminConnection,
	database: string,
	env: Env = process.env
): Promise<TableCopy[]> {
	assertSafeIdentifier(database);
	const endpoint = nativeEndpointFor(target, env);

	await withClickHouseAdmin(target, async (run) => {
		await run(`CREATE DATABASE IF NOT EXISTS ${MOVE_DATABASE}`);
		await run(
			`CREATE TABLE IF NOT EXISTS ${LEDGER} (database String, table String, rows UInt64, copied_at DateTime DEFAULT now()) ENGINE = MergeTree ORDER BY (database, table)`
		);
	});

	const done = new Set(
		(await queryClickHouseAdmin<{ table: string }>(target, `SELECT table FROM ${LEDGER} WHERE database = {database:String}`, { database })).map(
			(row) => row.table
		)
	);
	const sourceTables = await queryClickHouseAdmin<{ name: string }>(
		source,
		`SELECT name FROM system.tables WHERE database = {database:String} AND NOT is_temporary AND NOT startsWith(name, '.inner') AND engine NOT IN {engines:Array(String)} ORDER BY name`,
		{ database, engines: NOT_COPIED_ENGINES }
	);
	const targetTables = await queryClickHouseAdmin<{ name: string; engine: string; create_table_query: string }>(
		target,
		`SELECT name, engine, create_table_query FROM system.tables WHERE database = {database:String}`,
		{ database }
	);
	const onTarget = new Set(targetTables.filter((t) => !NOT_COPIED_ENGINES.includes(t.engine)).map((t) => t.name));
	const rebuilt = viewTargets(targetTables.filter((t) => t.engine === "MaterializedView"), database);

	const report: TableCopy[] = [];
	for (const { name: table } of sourceTables) {
		if (done.has(table)) {
			report.push({ table, skipped: "already-copied" });
			continue;
		}
		if (!onTarget.has(table)) {
			report.push({ table, skipped: "not-on-target" });
			continue;
		}
		if (rebuilt.has(table)) {
			report.push({ table, skipped: "rebuilt-by-view" });
			continue;
		}

		const from = `${database}.${quoteIdentifier(table)}`;
		const expected = await count(source, from);
		if (expected > 0) {
			const insertable = await queryClickHouseAdmin<{ name: string; type: string }>(
				target,
				`SELECT name, type FROM system.columns WHERE database = {database:String} AND table = {table:String} AND default_kind NOT IN ('MATERIALIZED', 'ALIAS', 'EPHEMERAL') ORDER BY position`,
				{ database, table }
			);
			const present = new Set(
				(
					await queryClickHouseAdmin<{ name: string }>(
						source,
						`SELECT name FROM system.columns WHERE database = {database:String} AND table = {table:String} AND default_kind != 'ALIAS'`,
						{ database, table }
					)
				).map((c) => c.name)
			);
			const shared = insertable.filter((c) => present.has(c.name));
			const columns = shared.map((c) => c.name);
			if (!columns.length) {
				report.push({ table, skipped: "no-shared-columns" });
				continue;
			}

			const staging = stagingName(database, table);
			const stagingRef = `${MOVE_DATABASE}.${quoteIdentifier(staging)}`;
			await withClickHouseAdmin(target, async (run) => {
				await run(`DROP TABLE IF EXISTS ${stagingRef} SYNC`);
				await run(stagingStatement(stagingRef, shared));
			});
			if (copyMode(env) === "pull") {
				const sourceEndpoint = nativeEndpointFor(source, env);
				await withClickHouseAdmin(
					target,
					async (run) => {
						await run(pullStatement({ database, table, staging, columns, endpoint: sourceEndpoint, source }));
					},
					{ requestTimeoutMs: COPY_TIMEOUT_MS }
				);
			} else {
				await withClickHouseAdmin(
					source,
					async (run) => {
						await run(pushStatement({ database, table, staging, columns, endpoint, target }));
					},
					{ requestTimeoutMs: COPY_TIMEOUT_MS }
				);
			}
			const staged = await count(target, stagingRef);
			if (staged !== expected) {
				throw new Error(`${database}.${table}: ${staged} rows reached the target of ${expected}; the staging table is kept for a look`);
			}
			const list = columns.map(quoteIdentifier).join(", ");
			await withClickHouseAdmin(
				target,
				async (run) => {
					await run(`INSERT INTO ${from} (${list}) SELECT ${list} FROM ${stagingRef} SETTINGS max_execution_time = 0`);
				},
				{ requestTimeoutMs: COPY_TIMEOUT_MS }
			);
		}

		await withClickHouseAdmin(target, async (run) => {
			await run(`INSERT INTO ${LEDGER} (database, table, rows) VALUES (${quoteString(database)}, ${quoteString(table)}, ${expected})`);
			if (expected > 0) await run(`DROP TABLE IF EXISTS ${MOVE_DATABASE}.${quoteIdentifier(stagingName(database, table))} SYNC`);
		});
		consoleLog(`Copied ${database}.${table}: ${expected} rows`);
		report.push({ table, rows: expected });
	}
	return report;
}
