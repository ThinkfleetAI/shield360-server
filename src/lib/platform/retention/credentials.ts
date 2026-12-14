import type { DataRetentionSettings } from "@/lib/platform/retention/model";
import type { VaultRef } from "@/lib/platform/vault/fingerprints";

// SHIELD: credential fingerprints — what ingest needs to keep a secret as a
// type, a keyed fingerprint and a vault reference, and nothing of its value.
//
// The tenant's guard fingerprint key lets ingest fingerprint a secret it
// finds in free text the same way every guard does, and the vault map lets
// a finding name the vault entry its fingerprint matches. Both are scoped to
// one tenant (one environment's database): a fingerprint made under another
// tenant's key never matches.

export type CredentialContext = {
	/** The tenant's guard fingerprint key; absent means tokens carry the kind alone. */
	fingerprintKey?: string;
	/** Fingerprint → vault entry, for this tenant under fingerprintKey. */
	vault?: ReadonlyMap<string, VaultRef>;
};

export const NO_CREDENTIALS: CredentialContext = Object.freeze({});

/** The tenant's existing guard fingerprint key, or "" (it is never created here). */
async function readFingerprintKey(tenantId: string): Promise<string> {
	const [{ default: prisma }, { decryptValue }] = await Promise.all([import("@/lib/prisma"), import("@/utils/crypto")]);
	const row = await prisma.collectorPolicy.findUnique({ where: { databaseConfigId: tenantId }, select: { guardFingerprintKey: true } });
	return row?.guardFingerprintKey ? decryptValue(row.guardFingerprintKey, { logErrors: false }) : "";
}

/**
 * What ingest needs for `tenantId` under `settings`. Fingerprints are
 * sensitive values in the data retention setting, so without
 * storeSensitiveValues there is no key (tokens carry the kind alone) and no
 * vault map. Never throws; a failure gives tokens without fingerprints and
 * no vault references.
 */
export async function credentialContextFor(tenantId: string, settings: DataRetentionSettings): Promise<CredentialContext> {
	if (!tenantId || !settings.storeSensitiveValues) return NO_CREDENTIALS;
	try {
		const fingerprintKey = await readFingerprintKey(tenantId);
		if (!fingerprintKey) return NO_CREDENTIALS;
		const { vaultFingerprintsFor } = await import("@/lib/platform/vault/fingerprints");
		return { fingerprintKey, vault: await vaultFingerprintsFor(tenantId, fingerprintKey) };
	} catch {
		return NO_CREDENTIALS;
	}
}
