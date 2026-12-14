import prisma from "@/lib/prisma";
import { encryptValue } from "@/utils/crypto";
import {
	isLegacyPlaintextPassword,
	sealDatabaseConfigPassword,
} from "@/lib/tenancy/db-config-password";

/**
 * SHIELD: encrypt the database config passwords stored before they were
 * encrypted at rest (db-config-password.ts).
 *
 * Runs in the deploy's migrate step, before the ClickHouse migrations
 * (lib/startup/node.ts), with the same environment, and so the same key, as
 * the app pods. It is not a Prisma SQL migration because encrypting needs
 * that key.
 *
 * - Idempotent: only rows whose password lacks the `enc:v1:` prefix are read,
 *   so a second run finds nothing to do.
 * - Safe beside live traffic: each row is written only if its password is
 *   still the plaintext that was read (compare-and-set), so a password saved
 *   from the UI meanwhile is never overwritten. Until a row is done the app
 *   reads its plaintext as it always has.
 * - Batched by id, so a large table is never held in memory.
 * - Logs counts only, never a password or a config's connection details.
 */

export type DatabaseConfigPasswordBackfillSummary = {
	/** False when no encryption key is configured; nothing was changed. */
	ran: boolean;
	/** Plaintext rows found. */
	scanned: number;
	/** Rows now stored encrypted. */
	encrypted: number;
	/** Rows changed by someone else between the read and the write; left alone. */
	skipped: number;
	/** Rows whose write failed. */
	failed: number;
};

const LEGACY_PLAINTEXT = {
	AND: [
		{ password: { not: null } },
		{ password: { not: "" } },
		{ NOT: { password: { startsWith: "enc:v1:" } } },
	],
};

function hasEncryptionKey(): boolean {
	try {
		encryptValue("probe");
		return true;
	} catch {
		return false;
	}
}

export async function encryptLegacyDatabaseConfigPasswords({
	batchSize = 100,
	log = console.log,
}: { batchSize?: number; log?: (message: string) => void } = {}): Promise<DatabaseConfigPasswordBackfillSummary> {
	const summary: DatabaseConfigPasswordBackfillSummary = { ran: false, scanned: 0, encrypted: 0, skipped: 0, failed: 0 };
	if (!hasEncryptionKey()) {
		log("⚠️  Database config passwords: no encryption key (SHIELD360_VAULT_ENCRYPTION_KEY or NEXTAUTH_SECRET); plaintext rows left as they are");
		return summary;
	}
	summary.ran = true;

	let cursor: string | undefined;
	for (;;) {
		const rows: { id: string; password: string | null }[] = await prisma.databaseConfig.findMany({
			where: { ...LEGACY_PLAINTEXT, ...(cursor ? { id: { gt: cursor } } : {}) },
			select: { id: true, password: true },
			orderBy: { id: "asc" },
			take: batchSize,
		});
		if (!rows.length) break;
		cursor = rows[rows.length - 1].id;

		for (const row of rows) {
			if (!isLegacyPlaintextPassword(row.password)) continue;
			summary.scanned += 1;
			try {
				const { count } = await prisma.databaseConfig.updateMany({
					where: { id: row.id, password: row.password },
					data: { password: sealDatabaseConfigPassword(row.password) },
				});
				if (count === 1) summary.encrypted += 1;
				else summary.skipped += 1;
			} catch {
				// The error may quote the statement; it is not logged.
				summary.failed += 1;
			}
		}
		if (rows.length < batchSize) break;
	}

	log(
		`🔐 Database config passwords: ${summary.encrypted} encrypted, ${summary.skipped} changed meanwhile, ${summary.failed} failed (of ${summary.scanned} stored in plaintext)`
	);
	return summary;
}
