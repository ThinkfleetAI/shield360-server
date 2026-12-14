// SHIELD: a tenant's background ClickHouse login.
//
// The span rollup backfill and background telemetry queries run long, heavy
// statements. On the tenant's own login they would count against the quota
// that ingest, dashboards and the Telemetry pages share, and could use it up.
// So the cloud edition gives each platform-provisioned tenant a third login,
// `<user>_bg`, under its own settings profile (two threads, a lower memory
// cap, two queries at a time) and its own quota (clickhouse-guardrails.ts).
// It may read and write the tenant's own database and nothing else; the
// background queries additionally run with readonly=1.
//
// Made by the migrate step's reconcile (clickhouse-reconcile.ts) and at
// provisioning. Configs somebody connected themselves have none.

import { meetsClickHousePasswordPolicy, newClickHousePassword } from "@/lib/tenancy/clickhouse-password";
import type { DatabaseConfig } from "@prisma/client";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { consoleLog } from "@/utils/log";
import {
	assertSafeIdentifier,
	backgroundClickHouseLimits,
	backgroundLoginStatements,
	tenantBackgroundUserName,
	TENANT_BACKGROUND_PROFILE,
	type ClickHouseAdminRunner,
} from "@/lib/tenancy/clickhouse-guardrails";

const ENCRYPTED_PREFIX = "enc:v1:";

/** SHIELD360_CLICKHOUSE_BACKGROUND_USERS=off stops making them. */
export function backgroundUsersEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return (env.SHIELD360_CLICKHOUSE_BACKGROUND_USERS || "").trim().toLowerCase() !== "off";
}

/** Runs DDL carrying a password, with the password kept out of any error. */
function redacting(run: ClickHouseAdminRunner, secret: string): ClickHouseAdminRunner {
	return async (statement) => {
		try {
			await run(statement);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(message.split(secret).join("[redacted]"));
		}
	};
}

/** The grants: the tenant's own database, read and write, nothing else. */
export function backgroundGrantStatement(database: string, backgroundUsername: string): string {
	assertSafeIdentifier(database);
	assertSafeIdentifier(backgroundUsername);
	return `GRANT SELECT, INSERT, ALTER, CREATE TABLE, DROP TABLE, TRUNCATE, SHOW TABLES, SHOW COLUMNS ON ${database}.* TO ${backgroundUsername} WITH REPLACE OPTION`;
}

/**
 * Make sure the tenant's background login exists with its stored password,
 * profile, grants and quota. Idempotent and self-healing, like the read login.
 * The background profile must exist first (backgroundProfileStatements).
 */
export async function ensureTenantBackgroundLogin(
	run: ClickHouseAdminRunner,
	{ databaseConfigId, database, username }: { databaseConfigId: string; database: string; username: string }
): Promise<{ backgroundUsername: string; created: boolean }> {
	const backgroundUsername = tenantBackgroundUserName(username);
	assertSafeIdentifier(database);
	assertSafeIdentifier(backgroundUsername);

	const stored = await prisma.databaseConfigBackgroundCredential.findUnique({ where: { databaseConfigId } });
	let password = stored ? decryptValue(stored.passwordEncrypted, { logErrors: false }) : "";
	const reusable = !!stored && stored.username === backgroundUsername && !!password && !password.startsWith(ENCRYPTED_PREFIX) && meetsClickHousePasswordPolicy(password);
	if (!reusable) {
		password = newClickHousePassword();
		await prisma.databaseConfigBackgroundCredential.upsert({
			where: { databaseConfigId },
			create: { databaseConfigId, username: backgroundUsername, passwordEncrypted: encryptValue(password) },
			update: { username: backgroundUsername, passwordEncrypted: encryptValue(password) },
		});
	}

	const safe = redacting(run, password);
	const identified = `IDENTIFIED WITH sha256_password BY '${password}'`;
	await safe(`CREATE USER IF NOT EXISTS ${backgroundUsername} ${identified} SETTINGS PROFILE '${TENANT_BACKGROUND_PROFILE}'`);
	await safe(`ALTER USER ${backgroundUsername} ${identified} SETTINGS PROFILE '${TENANT_BACKGROUND_PROFILE}'`);
	await run(backgroundGrantStatement(database, backgroundUsername));
	for (const statement of backgroundLoginStatements(username, backgroundClickHouseLimits())) await run(statement);
	return { backgroundUsername, created: !reusable };
}

/**
 * The config background work should connect with: the tenant's background
 * login, or null when the config has none (not provisioned by the platform,
 * not reconciled yet, or the password does not decrypt).
 */
export async function backgroundConfigFor<T extends DatabaseConfig>(dbConfig: T): Promise<T | null> {
	if (!dbConfig?.id) return null;
	try {
		const row = await prisma.databaseConfigBackgroundCredential.findUnique({ where: { databaseConfigId: dbConfig.id } });
		if (!row) return null;
		const password = decryptValue(row.passwordEncrypted, { logErrors: false });
		if (!password || password.startsWith(ENCRYPTED_PREFIX)) {
			consoleLog(`ClickHouse background login for ${dbConfig.id} does not decrypt`);
			return null;
		}
		return { ...dbConfig, username: row.username, password };
	} catch (error) {
		consoleLog(`ClickHouse background login lookup failed for ${dbConfig.id}: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
}
