// SHIELD: a tenant's SELECT-only ClickHouse login, and the reads that use it.
//
// The cloud edition gives each tenant a read-write login (provision.ts) that
// migrations, ingest and the intelligence jobs need. Dashboards, telemetry
// pages and cost reports only read, yet ran on that same login, so the SQL
// checks in front of them were the only thing between a crafted widget query
// and DDL or DML on the tenant's data. A second login, granted SELECT on the
// tenant's database and nothing else, makes ClickHouse itself refuse.
//
// Rolled out in stages by SHIELD360_CLICKHOUSE_READ_USERS:
//   off        nothing: no read logins are made, reads use the tenant login.
//   provision  (default) read logins are made at provisioning and backfilled
//              by the migrate step, but reads still use the tenant login.
//   on         as provision, and read paths use the read login.
// Configs without a read login (connected by a customer, or not yet
// backfilled) always read with their own credentials.

import { meetsClickHousePasswordPolicy, newClickHousePassword } from "@/lib/tenancy/clickhouse-password";
import type { DatabaseConfig } from "@prisma/client";

import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { consoleLog } from "@/utils/log";
import { tenantReadUserName } from "@/lib/tenancy/provision-names";
import { markReadLogin } from "@/lib/tenancy/read-login-marker";
import {
	assertSafeIdentifier,
	TENANT_READ_PROFILE,
	type ClickHouseAdminRunner,
} from "@/lib/tenancy/clickhouse-guardrails";

export type ReadUsersMode = "off" | "provision" | "on";

const ENCRYPTED_PREFIX = "enc:v1:";

export function readUsersMode(env: Record<string, string | undefined> = process.env): ReadUsersMode {
	const value = env.SHIELD360_CLICKHOUSE_READ_USERS?.trim().toLowerCase();
	if (value === "off" || value === "on") return value;
	return "provision";
}

export { tenantReadUserName };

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

/**
 * Make sure the tenant's read login exists, matches its stored password, and
 * can do nothing but SELECT on the tenant's database.
 *
 * Idempotent and self-healing: a stored password that no longer decrypts (the
 * encryption key changed) is replaced, a login lost with the server is made
 * again, and the grants are reset to exactly SELECT on the one database.
 * The settings profile must exist first (ensureTenantProfiles).
 */
export async function ensureTenantReadLogin(
	run: ClickHouseAdminRunner,
	{ databaseConfigId, database, username }: { databaseConfigId: string; database: string; username: string }
): Promise<{ readUsername: string; created: boolean }> {
	const readUsername = tenantReadUserName(username);
	assertSafeIdentifier(database);
	assertSafeIdentifier(readUsername);

	const stored = await prisma.databaseConfigReadCredential.findUnique({ where: { databaseConfigId } });
	let password = stored ? decryptValue(stored.passwordEncrypted, { logErrors: false }) : "";
	const reusable = !!stored && stored.username === readUsername && !!password && !password.startsWith(ENCRYPTED_PREFIX) && meetsClickHousePasswordPolicy(password);
	if (!reusable) {
		password = newClickHousePassword();
		// Stored before ClickHouse is told: if what follows fails, the next run
		// finds this password and sets it, rather than generating another.
		await prisma.databaseConfigReadCredential.upsert({
			where: { databaseConfigId },
			create: { databaseConfigId, username: readUsername, passwordEncrypted: encryptValue(password) },
			update: { username: readUsername, passwordEncrypted: encryptValue(password) },
		});
		forgetReadCredential(databaseConfigId);
	}

	const safe = redacting(run, password);
	const identified = `IDENTIFIED WITH sha256_password BY '${password}'`;
	await safe(`CREATE USER IF NOT EXISTS ${readUsername} ${identified} SETTINGS PROFILE '${TENANT_READ_PROFILE}'`);
	await safe(`ALTER USER ${readUsername} ${identified} SETTINGS PROFILE '${TENANT_READ_PROFILE}'`);
	// WITH REPLACE OPTION: these become its only grants, whatever it had.
	await run(`GRANT SELECT ON ${database}.* TO ${readUsername} WITH REPLACE OPTION`);
	return { readUsername, created: !reusable };
}

// ---------------------------------------------------------------- reads

type CachedCredential = {
	expires: number;
	/** When the row was read; a config changed after this is looked up again. */
	fetchedAt: number;
	credential: { username: string; password: string; updatedAt: Date } | null;
};

const CACHE_TTL_MS = 60_000;
const CACHE_KEY = Symbol.for("shield360.clickhouseReadCredentials");
const cache: Map<string, CachedCredential> =
	((globalThis as Record<symbol, unknown>)[CACHE_KEY] as Map<string, CachedCredential>) ||
	((globalThis as Record<symbol, unknown>)[CACHE_KEY] = new Map<string, CachedCredential>());

/** For tests: forget every cached read credential. */
export function clearReadCredentialCache(): void {
	cache.clear();
}

/**
 * SHIELD: forget one config's cached read credential, when its read login is
 * replaced (an upgrade moving the tenant to another server, retarget.ts).
 */
export function forgetReadCredential(databaseConfigId: string): void {
	cache.delete(databaseConfigId);
}

/**
 * `notBefore`: the config's own updatedAt. A cached entry read before the
 * config last changed is read again, so a config repointed at another server
 * (retarget.ts) is never paired with the previous server's read login, in
 * this process or any other.
 */
async function readCredential(databaseConfigId: string, notBefore = 0): Promise<CachedCredential["credential"]> {
	const now = Date.now();
	const hit = cache.get(databaseConfigId);
	if (hit && hit.expires > now && hit.fetchedAt >= notBefore) return hit.credential;

	let credential: CachedCredential["credential"] = null;
	try {
		const row = await prisma.databaseConfigReadCredential.findUnique({ where: { databaseConfigId } });
		if (row) {
			const password = decryptValue(row.passwordEncrypted, { logErrors: false });
			if (password && !password.startsWith(ENCRYPTED_PREFIX)) {
				credential = { username: row.username, password, updatedAt: row.updatedAt };
			} else {
				consoleLog(`ClickHouse read login for ${databaseConfigId} does not decrypt; reading with the tenant login`);
			}
		}
	} catch (error) {
		// A lookup failure must not fail the read: the tenant login still works.
		consoleLog(`ClickHouse read login lookup failed for ${databaseConfigId}: ${error instanceof Error ? error.message : String(error)}`);
	}
	cache.set(databaseConfigId, { expires: now + CACHE_TTL_MS, fetchedAt: now, credential });
	return credential;
}

/**
 * The config a read should connect with: the tenant's read login when read
 * logins are on and this config has one, otherwise the config unchanged.
 *
 * Same id, so callers still see one data source; it is marked as the read
 * login, and the pools key on that, so the two logins never share a connection.
 * `updatedAt` moves with the credential, so a new password replaces pooled
 * connections.
 */
export async function readerConfigFor<T extends DatabaseConfig>(dbConfig: T): Promise<T> {
	if (!dbConfig?.id || readUsersMode() !== "on") return dbConfig;
	const configUpdated = dbConfig.updatedAt instanceof Date ? dbConfig.updatedAt.getTime() : 0;
	const credential = await readCredential(dbConfig.id, configUpdated);
	if (!credential) return dbConfig;
	return markReadLogin({
		...dbConfig,
		username: credential.username,
		password: credential.password,
		updatedAt: new Date(Math.max(configUpdated, credential.updatedAt.getTime())),
	});
}
