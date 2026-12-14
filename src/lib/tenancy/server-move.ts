import "server-only";

import prisma from "@/lib/prisma";
import migrations from "@/clickhouse/migrations";
import { consoleLog } from "@/utils/log";
import { withLease } from "@/lib/scheduler/lease";
import { sealDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";
import { tenantDatabaseName, tenantUserName } from "@/lib/tenancy/provision-names";
import {
	platformClickHouseAdmin,
	queryClickHouseAdmin,
	sameServer,
	withClickHouseAdmin,
	type ClickHouseAdminConnection,
} from "@/lib/tenancy/clickhouse-admin";
import { assertSafeIdentifier } from "@/lib/tenancy/clickhouse-guardrails";
import { assertTenantUsable, createTenantDatabaseOn, ensureSignalBindings, newTenantPassword } from "@/lib/tenancy/provision";
import { copyTenantDatabase, type TableCopy } from "@/lib/tenancy/tenant-data-copy";

// SHIELD: moving every database the platform runs off one or more old
// ClickHouse servers and onto the platform server (INIT_DB_*), with its data:
// the move from the in-cluster servers to ClickHouse Cloud.
//
// Run once, by a Job (deploy/k8s/shared/clickhouse-move-job.yaml), with
// INIT_DB_* already naming the new server and SHIELD360_CLICKHOUSE_MOVE_SOURCES
// naming the old ones. In order:
//
//   1. Every platform-made config on an old server is pointed at the new one
//      in place (same id, so keys, devices and bindings carry over), with a
//      new login there, and its schema is built by the app's migrations.
//      The platform's own config (the bundled database) moves with the
//      administrator's login. Writes go to the new server from here on.
//   2. The caller's migrate run then reconciles read and background logins
//      and quotas on the new server (clickhouse-reconcile.ts).
//   3. After a pause for any process holding a config from before step 1,
//      each moved database's rows are copied (tenant-data-copy.ts), so the
//      old server is read while nothing writes to it.
//
// Idempotent: a config already on the new server is not touched again, and
// the copy ledger skips finished tables, so a rerun carries on after a
// failure. A config on an old server that the platform did not make (a
// customer's own) cannot be moved and is reported. SHIELD360_CLICKHOUSE_MOVE_ONLY
// (comma-separated config ids) limits a run to those configs, for a trial.

type Env = Record<string, string | undefined>;

const SETTLE_MS = 2 * 60 * 1000;

export type MoveSource = ClickHouseAdminConnection;

export type MoveSummary = {
	ran: boolean;
	moved: string[];
	copied: { databaseConfigId: string; database: string; tables: TableCopy[] }[];
	failed: { databaseConfigId: string; error: string }[];
	notMovable: string[];
};

/** The old servers, from SHIELD360_CLICKHOUSE_MOVE_SOURCES (JSON: [{host, port, username, password}]). */
export function moveSources(env: Env = process.env): MoveSource[] {
	const raw = env.SHIELD360_CLICKHOUSE_MOVE_SOURCES?.trim();
	if (!raw) return [];
	const parsed: unknown = JSON.parse(raw);
	if (!Array.isArray(parsed)) throw new Error("SHIELD360_CLICKHOUSE_MOVE_SOURCES must be a JSON array");
	return parsed.map((entry, i) => {
		const e = entry as Partial<MoveSource>;
		if (!e?.host || !e.password) throw new Error(`SHIELD360_CLICKHOUSE_MOVE_SOURCES[${i}] needs host and password`);
		return { host: String(e.host), port: String(e.port || "8123"), username: String(e.username || "default"), password: String(e.password) };
	});
}

function onlyIds(env: Env): Set<string> | null {
	const ids = (env.SHIELD360_CLICKHOUSE_MOVE_ONLY || "").split(",").map((s) => s.trim()).filter(Boolean);
	return ids.length ? new Set(ids) : null;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

type ConfigRow = {
	id: string;
	host: string;
	port: string;
	database: string;
	username: string;
	projectId: string | null;
	environment: string;
};

/** The configs to move, each with the old server it is on. */
async function configsOnSources(sources: MoveSource[], env: Env): Promise<{ config: ConfigRow; source: MoveSource }[]> {
	const only = onlyIds(env);
	const configs = await prisma.databaseConfig.findMany({
		select: { id: true, host: true, port: true, database: true, username: true, projectId: true, environment: true },
		orderBy: { createdAt: "asc" },
	});
	const found: { config: ConfigRow; source: MoveSource }[] = [];
	for (const config of configs as ConfigRow[]) {
		if (only && !only.has(config.id)) continue;
		const source = sources.find((s) => sameServer(s, config.host, config.port));
		if (source) found.push({ config, source });
	}
	return found;
}

/** Point one config at the new server and build its schema there. */
async function repoint(config: ConfigRow, source: MoveSource, target: ClickHouseAdminConnection): Promise<"tenant" | "platform" | null> {
	const isTenant =
		!!config.projectId && config.database === tenantDatabaseName(config.projectId) && config.username === tenantUserName(config.projectId);
	const isPlatform = !isTenant && config.username === source.username;
	if (!isTenant && !isPlatform) return null;

	if (isTenant) {
		const password = newTenantPassword();
		await createTenantDatabaseOn(target, { database: config.database, username: config.username, password });
		// The stored read login belongs to the old server; the migrate run's
		// reconcile makes it again on the new one from the stored password.
		await prisma.databaseConfig.update({
			where: { id: config.id },
			data: { host: target.host, port: String(target.port), password: sealDatabaseConfigPassword(password) },
		});
	} else {
		// The bundled database: the collector makes it when it first writes,
		// but the migrations below may get there first.
		assertSafeIdentifier(config.database);
		await withClickHouseAdmin(target, (run) => run(`CREATE DATABASE IF NOT EXISTS ${config.database}`));
		await prisma.databaseConfig.update({
			where: { id: config.id },
			data: {
				host: target.host,
				port: String(target.port),
				username: target.username,
				password: sealDatabaseConfigPassword(target.password),
			},
		});
	}
	// The ledger is per config, and says the old server's schema exists.
	await prisma.clickhouseMigrations.deleteMany({ where: { databaseConfigId: config.id } });
	await migrations(config.id);
	if (isTenant && config.projectId) {
		await ensureSignalBindings(config.projectId, config.id, config.environment);
		await assertTenantUsable(config.projectId, config.id, config.environment);
	}
	return isTenant ? "tenant" : "platform";
}

/**
 * Step 1 of the move: repoint every config on an old server. Returns what
 * the copy (step 3) needs. Under a lease, so two pods never move at once.
 */
export async function moveConfigsToPlatformServer(env: Env = process.env): Promise<{ summary: MoveSummary; pending: { config: ConfigRow; source: MoveSource }[] }> {
	const summary: MoveSummary = { ran: false, moved: [], copied: [], failed: [], notMovable: [] };
	const sources = moveSources(env);
	if (!sources.length || !env.INIT_DB_PASSWORD) return { summary, pending: [] };
	const target = platformClickHouseAdmin(env);
	if (sources.some((s) => sameServer(s, target.host, target.port))) {
		throw new Error("A move source is the platform server itself; point INIT_DB_* at the new server first");
	}

	const pending: { config: ConfigRow; source: MoveSource }[] = [];
	const outcome = await withLease("clickhouse-server-move", 30 * 60_000, async () => {
		for (const item of await configsOnSources(sources, env)) {
			try {
				const kind = await repoint(item.config, item.source, target);
				if (!kind) {
					summary.notMovable.push(item.config.id);
					consoleLog(`ClickHouse move: config ${item.config.id} on ${item.source.host} was not made by the platform and stays where it is`);
					continue;
				}
				summary.moved.push(item.config.id);
				pending.push(item);
				consoleLog(`ClickHouse move: ${kind} config ${item.config.id} (${item.config.database}) now on ${target.host}`);
			} catch (error) {
				summary.failed.push({ databaseConfigId: item.config.id, error: message(error) });
			}
		}
	});
	summary.ran = outcome.ran;
	return { summary, pending };
}

/**
 * Step 3 of the move: copy the rows of every database that was moved, and of
 * any moved earlier whose copy did not finish. Configs already on the new
 * server are found by their database still existing on an old one.
 */
export async function copyMovedDatabases(
	summary: MoveSummary,
	pending: { config: ConfigRow; source: MoveSource }[],
	env: Env = process.env,
	settleMs = SETTLE_MS
): Promise<MoveSummary> {
	const sources = moveSources(env);
	if (!sources.length || !env.INIT_DB_PASSWORD) return summary;
	const target = platformClickHouseAdmin(env);

	// Configs a previous run already repointed: on the new server, with their
	// database still on an old one. The ledger makes copying them again safe.
	const only = onlyIds(env);
	const onTarget = (
		(await prisma.databaseConfig.findMany({
			select: { id: true, host: true, port: true, database: true, username: true, projectId: true, environment: true },
		})) as ConfigRow[]
	).filter((c) => sameServer(target, c.host, c.port) && (!only || only.has(c.id)) && !pending.some((p) => p.config.id === c.id));
	const work = [...pending];
	for (const config of onTarget) {
		for (const source of sources) {
			const exists = await queryClickHouseAdmin<{ n: string }>(source, "SELECT count() AS n FROM system.databases WHERE name = {database:String}", {
				database: config.database,
			}).catch(() => [{ n: "0" }]);
			if (Number(exists[0]?.n) > 0) work.push({ config, source });
		}
	}
	if (!work.length) return summary;

	if (pending.length && settleMs > 0) {
		consoleLog(`ClickHouse move: waiting ${Math.round(settleMs / 1000)} s for every process to pick up the moved configs`);
		await new Promise((resolve) => setTimeout(resolve, settleMs));
	}
	for (const { config, source } of work) {
		try {
			const tables = await copyTenantDatabase(source, target, config.database, env);
			summary.copied.push({ databaseConfigId: config.id, database: config.database, tables });
		} catch (error) {
			summary.failed.push({ databaseConfigId: config.id, error: `copy: ${message(error)}` });
		}
	}
	return summary;
}
