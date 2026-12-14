import getMessage from "@/constants/messages";
import { decryptValue, encryptValue, isEncrypted } from "@/utils/crypto";

/**
 * SHIELD: a database config's ClickHouse password, encrypted at rest.
 *
 * `DatabaseConfig.password` holds the tenant's read-write ClickHouse password
 * (or the one a customer typed into the connection form). It is stored as an
 * `enc:v1:` value (utils/crypto.ts, AES-256-GCM, keyed by
 * SHIELD360_VAULT_ENCRYPTION_KEY, else NEXTAUTH_SECRET), the same scheme as
 * vault values and connector secrets.
 *
 * - Every write goes through `sealDatabaseConfigPassword` (or
 *   `sealPasswordField`), so nothing new is stored in plaintext.
 * - The plaintext is recovered in one place, `openDatabaseConfigPassword`,
 *   called only where a ClickHouse connection is built. Everything else
 *   carries the sealed value around.
 * - A value without the prefix is a legacy plaintext row, written before this
 *   existed. It is used as it is, so a partly backfilled database keeps
 *   working, and the deploy's migrate step encrypts it
 *   (db-config-password-backfill.ts).
 * - A sealed value that does not decrypt (the key is missing, or is not the one
 *   it was sealed with) is an error, said plainly. It is never sent to
 *   ClickHouse as if it were the password, and never replaced by an empty one.
 */

/** What the API shows in place of a stored password; never stored itself. */
export const DATABASE_CONFIG_PASSWORD_MASK = "****";

export class DatabaseConfigPasswordError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DatabaseConfigPasswordError";
	}
}

/** The stored form of a password. `undefined` (leave unchanged), null and "" pass through. */
export function sealDatabaseConfigPassword<T extends string | null | undefined>(value: T): T {
	if (typeof value !== "string" || value === "") return value;
	// Idempotent: an enc:v1 value is returned as it is.
	return encryptValue(value) as T;
}

/**
 * Seal the password of the data for a create or update, in place. The masked
 * value the API hands out ("****") means "unchanged", so it is removed rather
 * than stored as somebody's password; an absent password stays absent.
 */
export function sealPasswordField(data: { password?: string | null }): void {
	if (!data || !("password" in data)) return;
	if (data.password === undefined || data.password === DATABASE_CONFIG_PASSWORD_MASK) {
		delete data.password;
		return;
	}
	data.password = sealDatabaseConfigPassword(data.password);
}

/** Whether a stored password still needs encrypting (a legacy plaintext row). */
export function isLegacyPlaintextPassword(stored: string | null | undefined): stored is string {
	return typeof stored === "string" && stored !== "" && !isEncrypted(stored);
}

/**
 * The plaintext password, for building a ClickHouse connection and nothing
 * else. Legacy plaintext is returned as it is.
 */
export function openDatabaseConfigPassword(stored: string | null | undefined): string {
	if (!stored) return "";
	if (!isEncrypted(stored)) return stored;
	let plaintext: string;
	try {
		plaintext = decryptValue(stored, { logErrors: false });
	} catch {
		plaintext = stored;
	}
	if (isEncrypted(plaintext)) {
		// decryptValue hands the input back when it cannot decrypt it.
		throw new DatabaseConfigPasswordError(getMessage().DATABASE_CONFIG_PASSWORD_UNREADABLE);
	}
	return plaintext;
}
