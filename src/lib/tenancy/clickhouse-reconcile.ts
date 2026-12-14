// SHIELD: bring every platform-provisioned tenant's ClickHouse logins under
// the current limits, on every deploy.
//
// Tenants provisioned before the limits existed have a login with no settings
// profile, no quota and no read login; and a change to a limit in the
// environment has to reach every tenant, not only new ones. So the migrate
// step runs this before the schema migrations: it creates or updates the
// shared profiles once per server, then for each tenant makes its read login
// (unless read logins are off) and puts both logins under the profiles and
// the tenant's quota.
//
// Only configs the platform itself provisioned are touched: the database and
// login carry the tenant names derived from the project id, and the host is a
// server the platform administers. A customer's own ClickHouse, and the
// platform's own config (its administrator), are never altered.
//
// Idempotent and safe to rerun. A tenant that fails is reported and the rest
// carry on; nothing here blocks the schema migrations that follow.

import prisma from "@/lib/prisma";
import { isCloudEdition } from "@/lib/edition";
import { consoleLog } from "@/utils/log";
import { tenantDatabaseName, tenantReadUserName, tenantUserName } from "@/lib/tenancy/provision-names";
import {
	applyTenantLimits,
	ensureTenantProfiles,
	tenantClickHouseLimits,
} from "@/lib/tenancy/clickhouse-guardrails";
import {
	adminConnectionForHost,
	administeredServers,
	adminServerKey,
	withClickHouseAdmin,
	type ClickHouseAdminConnection,
} from "@/lib/tenancy/clickhouse-admin";
import { ensureTenantReadLogin, readUsersMode } from "@/lib/tenancy/read-credentials";
// SHIELD: the background login (span rollup backfill, background queries).
import { backgroundUsersEnabled, ensureTenantBackgroundLogin } from "@/lib/tenancy/background-credentials";
import { backgroundClickHouseLimits, backgroundProfileStatements } from "@/lib/tenancy/clickhouse-guardrails";

export type TenantGuardrailSummary = {
	/** False when this deployment does not provision tenants (not cloud, or no administrator). */
	ran: boolean;
	tenants: number;
	readLoginsCreated: number;
	failed: { databaseConfigId: string; error: string }[];
};

type TenantConfig = {
	id: string;
	database: string;
	username: string;
	admin: ClickHouseAdminConnection;
};

function message(error: unknown): string {
	return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

/**
 * The configs the platform provisioned, grouped by the server they live on.
 * SHIELD: plans — every administered server (paid and free) has an entry,
 * even one with no tenants yet, so its profiles are kept current too.
 */
async function platformTenantConfigs(): Promise<Map<string, { admin: ClickHouseAdminConnection; tenants: TenantConfig[] }>> {
	const configs = await prisma.databaseConfig.findMany({
		select: { id: true, projectId: true, host: true, port: true, database: true, username: true },
		orderBy: { createdAt: "asc" },
	});
	const byServer = new Map<string, { admin: ClickHouseAdminConnection; tenants: TenantConfig[] }>();
	for (const admin of administeredServers()) byServer.set(adminServerKey(admin), { admin, tenants: [] });
	for (const config of configs) {
		if (!config.projectId) continue;
		if (config.database !== tenantDatabaseName(config.projectId)) continue;
		if (config.username !== tenantUserName(config.projectId)) continue;
		const admin = adminConnectionForHost(config.host, config.port);
		if (!admin) continue;
		const key = adminServerKey(admin);
		const server = byServer.get(key) || { admin, tenants: [] };
		server.tenants.push({ id: config.id, database: config.database, username: config.username, admin });
		byServer.set(key, server);
	}
	return byServer;
}

export async function reconcileTenantClickHouseLimits(): Promise<TenantGuardrailSummary> {
	const summary: TenantGuardrailSummary = { ran: false, tenants: 0, readLoginsCreated: 0, failed: [] };
	if (!isCloudEdition() || !process.env.INIT_DB_PASSWORD) return summary;
	summary.ran = true;

	const limits = tenantClickHouseLimits();
	const mode = readUsersMode();
	const byServer = await platformTenantConfigs();

	for (const { admin, tenants } of Array.from(byServer.values())) {
		await withClickHouseAdmin(admin, async (run) => {
			try {
				await ensureTenantProfiles(run, limits);
				if (backgroundUsersEnabled()) {
					for (const statement of backgroundProfileStatements(backgroundClickHouseLimits())) await run(statement);
				}
			} catch (error) {
				// Without the profiles no tenant on this server can be altered.
				for (const tenant of tenants) summary.failed.push({ databaseConfigId: tenant.id, error: message(error) });
				if (!tenants.length) summary.failed.push({ databaseConfigId: `server:${adminServerKey(admin)}`, error: message(error) });
				return;
			}
			for (const tenant of tenants) {
				try {
					let readUsername: string | null = null;
					if (mode !== "off") {
						const login = await ensureTenantReadLogin(run, {
							databaseConfigId: tenant.id,
							database: tenant.database,
							username: tenant.username,
						});
						readUsername = login.readUsername;
						if (login.created) summary.readLoginsCreated += 1;
					} else if (await prisma.databaseConfigReadCredential.findUnique({ where: { databaseConfigId: tenant.id }, select: { databaseConfigId: true } })) {
						// Off, but made earlier: keep it under its profile and quota.
						readUsername = tenantReadUserName(tenant.username);
					}
					await applyTenantLimits(run, { username: tenant.username, readUsername }, limits);
					if (backgroundUsersEnabled()) {
						await ensureTenantBackgroundLogin(run, {
							databaseConfigId: tenant.id,
							database: tenant.database,
							username: tenant.username,
						});
					}
					summary.tenants += 1;
				} catch (error) {
					summary.failed.push({ databaseConfigId: tenant.id, error: message(error) });
				}
			}
		}).catch((error) => {
			for (const tenant of tenants) summary.failed.push({ databaseConfigId: tenant.id, error: message(error) });
			if (!tenants.length) summary.failed.push({ databaseConfigId: `server:${adminServerKey(admin)}`, error: message(error) });
		});
	}

	for (const failure of summary.failed) {
		consoleLog(`ClickHouse tenant limits not applied for ${failure.databaseConfigId}: ${failure.error}`);
	}
	return summary;
}
