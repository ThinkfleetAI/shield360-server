import { randomBytes } from "node:crypto";

const GENERATED = /^Sh-[a-f0-9]{64}$/;

/**
 * Passwords for the ClickHouse logins the platform makes (tenant, read and
 * background). 32 random bytes as hex behind a fixed "Sh-": ClickHouse Cloud
 * refuses a password without an upper-case letter and a special character,
 * and "S" and "-" need no quoting in DDL or connection strings.
 */
export function newClickHousePassword(): string {
	return `Sh-${randomBytes(32).toString("hex")}`;
}

/**
 * Whether a stored password still passes ClickHouse Cloud's policy. Logins
 * made before the move were plain hex, so those are replaced, not reused.
 */
export function meetsClickHousePasswordPolicy(password: string): boolean {
	return password.length >= 12 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password) && /[^A-Za-z0-9]/.test(password);
}

/** Whether a password is one newClickHousePassword made, so it is safe to put inside a quoted DDL string. */
export function isGeneratedClickHousePassword(password: string): boolean {
	return GENERATED.test(password);
}
