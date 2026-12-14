import "server-only";

import prisma from "@/lib/prisma";
import migrations from "@/clickhouse/migrations";
import { consoleLog } from "@/utils/log";
import { withLease } from "@/lib/scheduler/lease";
import { tenantDatabaseName, tenantReadUserName, tenantUserName } from "@/lib/tenancy/provision-names";
import { tenantGuardrailDropStatements } from "@/lib/tenancy/clickhouse-guardrails";
import { sealDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";
import { forgetReadCredential } from "@/lib/tenancy/read-credentials";
import {
	adminConnectionForHost,
	provisioningAdmin,
	tierForHost,
	withClickHouseAdmin,
	type ClickHouseAdminConnection,
	type TenantTier,
} from "@/lib/tenancy/clickhouse-admin";
import {
	applyTenantReadLoginAndQuota,
	assertTenantUsable,
	autoProvisionsTenants,
	createTenantDatabaseOn,
	ensureSignalBindings,
	newTenantPassword,
} from "@/lib/tenancy/provision";

// SHIELD: plans — moving a project's tenant database to another server, for
// an organisation that upgrades from Personal (free server) to Team or
// Enterprise (paid server).
//
// A fresh database is made on the paid server and the project's existing
// DatabaseConfig is pointed at it in place: same id, so install keys,
// devices, API keys, policies and bindings all carry over. Its migration
// ledger is cleared so the schema is built on the new server.
//
// Data is not copied. The old database stays on the free server, readable by
// nobody (no config names it), and is dropped after RETIRED_DATABASE_GRACE_DAYS
// by the plans job — so what was collected on the free plan ages out rather
// than moving. SHIELD360_UPGRADE_COPY_DATA=true copies it to the new server
// (tenant-data-copy.ts) once the config points there.

const DAY_MS = 24 * 60 * 60 * 1000;

export type RetargetResult = { databaseConfigId: string; from: TenantTier; to: TenantTier } | { skipped: string };

/** Optional data copy between servers, after the config points at `to`. Never throws. */
export async function copyTenantData(input: {
	databaseConfigId: string;
	database: string;
	from: ClickHouseAdminConnection | null;
	to: ClickHouseAdminConnection;
}): Promise<boolean> {
	if (!input.from) {
		consoleLog(`Tenant ${input.databaseConfigId}: the old server is not one the platform administers; nothing is copied.`);
		return false;
	}
	try {
		const { copyTenantDatabase } = await import("@/lib/tenancy/tenant-data-copy");
		await copyTenantDatabase(input.from, input.to, input.database);
		return true;
	} catch (error) {
		consoleLog(`Tenant ${input.databaseConfigId}: copying its data failed: ${error instanceof Error ? error.message : String(error)}`);
		return false;
	}
}

/** Move one platform-made config to `to`'s server. Idempotent: a config already there is left. */
export async function retargetDatabaseConfig(databaseConfigId: string, to: TenantTier, graceDays: number): Promise<RetargetResult> {
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { id: true, host: true, port: true, database: true, username: true, projectId: true, environment: true },
	});
	if (!config?.projectId) return { skipped: "no-config" };
	const from = tierForHost(config.host, config.port);
	// Only databases the platform made for this project: a customer's own
	// ClickHouse, or a shared one, is never moved.
	if (!from || config.database !== tenantDatabaseName(config.projectId)) return { skipped: "not-platform-made" };
	const target = provisioningAdmin(to);
	if (target.tier === from) return { skipped: "already-there" };

	const project = await prisma.project.findUnique({ where: { id: config.projectId }, select: { organisationId: true } });
	if (!project) return { skipped: "no-project" };

	const database = config.database;
	const username = tenantUserName(config.projectId);
	// Captured before the config is repointed: where the rows are copied from.
	const fromAdmin = adminConnectionForHost(config.host, config.port);
	const password = newTenantPassword();
	await createTenantDatabaseOn(target.admin, { database, username, password });

	await prisma.retiredTenantDatabase.create({
		data: {
			organisationId: project.organisationId,
			projectId: config.projectId,
			tier: from,
			host: config.host,
			port: String(config.port),
			database,
			username: config.username,
			dropAfter: new Date(Date.now() + graceDays * DAY_MS),
		},
	});

	// SHIELD: the SELECT-only login and quota, made again on the new server.
	// The stored read credential belonged to the old server's login, so it is
	// removed first and a fresh one generated. Before the config is repointed:
	// the config's new updatedAt then makes every process look the credential
	// up again (read-credentials.ts) instead of pairing the new server with a
	// cached login from the old one.
	await prisma.databaseConfigReadCredential.deleteMany({ where: { databaseConfigId: config.id } });
	forgetReadCredential(config.id);
	await applyTenantReadLoginAndQuota(target.admin, { databaseConfigId: config.id, database, username });

	await prisma.databaseConfig.update({
		where: { id: config.id },
		// SHIELD: the password is stored encrypted (db-config-password.ts).
		data: { host: target.admin.host, port: String(target.admin.port), username, password: sealDatabaseConfigPassword(password) },
	});
	// The ledger is per config, and says the old server's schema exists.
	await prisma.clickhouseMigrations.deleteMany({ where: { databaseConfigId: config.id } });
	await migrations(config.id);
	await ensureSignalBindings(config.projectId, config.id, config.environment);
	await assertTenantUsable(config.projectId, config.id, config.environment);

	if ((process.env.SHIELD360_UPGRADE_COPY_DATA || "").toLowerCase() === "true") {
		await copyTenantData({ databaseConfigId: config.id, database, from: fromAdmin, to: target.admin });
	}
	return { databaseConfigId: config.id, from, to: target.tier };
}

/**
 * Move every project of an organisation to the server its plan belongs on.
 * Under a per-organisation lease, so a webhook and the daily job never move
 * the same project at once. Never throws.
 */
export async function retargetOrganisation(organisationId: string, to: TenantTier, graceDays = 30): Promise<RetargetResult[]> {
	if (!autoProvisionsTenants()) return [];
	try {
		const outcome = await withLease(`tenant-retarget:${organisationId}`, 30 * 60_000, async () => {
			const configs = await prisma.databaseConfig.findMany({
				where: { project: { organisationId } },
				select: { id: true },
			});
			const results: RetargetResult[] = [];
			for (const config of configs) results.push(await retargetDatabaseConfig(config.id, to, graceDays));
			return results;
		});
		return outcome.ran ? outcome.result : [{ skipped: "lease-held" }];
	} catch (error) {
		consoleLog(`Moving organization ${organisationId}'s tenants failed: ${error instanceof Error ? error.message : String(error)}`);
		return [{ skipped: "error" }];
	}
}

/** Drop retired databases whose grace has passed. Never one a config still names. */
export async function dropRetiredDatabases(now = new Date()): Promise<{ dropped: number; errors: number }> {
	const due = await prisma.retiredTenantDatabase.findMany({
		where: { droppedAt: null, dropAfter: { lte: now } },
		take: 100,
	});
	let dropped = 0;
	let errors = 0;
	for (const row of due) {
		try {
			const admin = adminConnectionForHost(row.host, row.port);
			if (!admin || tierForHost(row.host, row.port) !== row.tier) throw new Error("server is not one the platform administers");
			if (row.database !== tenantDatabaseName(row.projectId)) throw new Error("not a tenant database name");
			const inUse = await prisma.databaseConfig.count({
				where: { host: row.host, port: row.port, database: row.database },
			});
			if (inUse > 0) throw new Error("a database config still names it");
			await withClickHouseAdmin(admin, async (run) => {
				await run(`DROP DATABASE IF EXISTS ${row.database} SYNC`);
				if (/^[a-z0-9_]{1,63}$/.test(row.username)) {
					// SHIELD: its quota and SELECT-only login go with it.
					for (const statement of tenantGuardrailDropStatements({
						username: row.username,
						readUsername: tenantReadUserName(row.username),
					})) {
						await run(statement);
					}
					await run(`DROP USER IF EXISTS ${row.username}`);
				}
			});
			await prisma.retiredTenantDatabase.update({ where: { id: row.id }, data: { droppedAt: now } });
			dropped += 1;
		} catch (error) {
			errors += 1;
			consoleLog(`Retired database ${row.id} not dropped: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return { dropped, errors };
}
