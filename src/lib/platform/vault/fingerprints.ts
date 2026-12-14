import { fingerprintValue } from "@/lib/platform/retention/sensitive";
import { isReferenceValue } from "./external/types";
import { SHIELD360_VAULT_TABLE_NAME } from "./table-details";

// SHIELD: credential fingerprints — linking a detected secret to the vault
// entry it is.
//
// Guards report a secret as its kind and a keyed fingerprint,
// HMAC-SHA256(tenant key, `${kind}:${normalise(kind, value)}`), first 16 hex.
// Fingerprinting each vault value here the same way, under the same tenant's
// key, lets a finding name the vault entry it matches — by id and name, never
// by value. The values are read, fingerprinted and dropped; only the
// fingerprint-to-reference map is kept, in memory, per tenant.
//
// Vault entries that are references to an external secret store (AWS Secrets
// Manager, HashiCorp Vault, Azure Key Vault, GCP Secret Manager) are skipped:
// Shield360 fetches those values only when a connector needs one, and pulling
// every secret from a customer's store to fingerprint it would be a new,
// broad read of their secrets.

export type VaultRef = { id: string; name: string };
export type VaultRow = { id?: unknown; key?: unknown; value?: unknown };

/** Kinds a guard may report a vault value as; each is fingerprinted. */
export const VAULT_MATCH_KINDS = [
	"api_key",
	"cloud_credential",
	"token",
	"password",
	"connection_string",
	"private_key",
	"payment_card",
	"ssn",
	"iban",
	"email",
	"phone",
] as const;

/** Most vault entries fingerprinted per tenant. */
export const MAX_VAULT_ENTRIES = 5000;

/**
 * How one stored value can appear to a guard: as itself, and for a token also
 * behind `Bearer `/`Basic `, and for a password as the right-hand side of an
 * assignment (normalise keeps only that side).
 */
function variants(kind: string, value: string): string[] {
	if (kind === "token") return [value, `Bearer ${value}`, `Basic ${value}`];
	if (kind === "password") return [`secret=${value}`];
	return [value];
}

/**
 * The fingerprint-to-reference map for already-decrypted vault rows. A row
 * without a value, or that is a reference to an external store, is skipped;
 * without a key nothing can be matched.
 */
export function vaultFingerprintsOf(key: string | undefined | null, rows: VaultRow[]): Map<string, VaultRef> {
	const out = new Map<string, VaultRef>();
	if (!key) return out;
	for (const row of rows.slice(0, MAX_VAULT_ENTRIES)) {
		const id = typeof row.id === "string" ? row.id : "";
		const name = typeof row.key === "string" ? row.key : "";
		const value = typeof row.value === "string" ? row.value : "";
		if (!id || !value.trim() || isReferenceValue(value)) continue;
		for (const kind of VAULT_MATCH_KINDS) {
			for (const form of variants(kind, value)) {
				const fp = fingerprintValue(key, kind, form);
				if (fp && !out.has(fp)) out.set(fp, { id, name });
			}
		}
	}
	return out;
}

/** How long a tenant's map is kept before the vault is read again. */
export const VAULT_FINGERPRINT_TTL_MS = 5 * 60_000;

type Entry = { at: number; key: string; map: Promise<Map<string, VaultRef>> };
const cache = new Map<string, Entry>();

/** Reads one tenant's vault values (decrypted), for fingerprinting only. */
async function readVault(tenantId: string): Promise<VaultRow[]> {
	const [{ dataCollector }, { decryptValue }] = await Promise.all([import("@/lib/platform/common"), import("@/utils/crypto")]);
	const { data, err } = await dataCollector(
		{ query: `SELECT id, key, value FROM ${SHIELD360_VAULT_TABLE_NAME} LIMIT ${MAX_VAULT_ENTRIES}` },
		"query",
		tenantId
	);
	if (err || !Array.isArray(data)) return [];
	return (data as VaultRow[]).map((row) => {
		let value = "";
		if (typeof row.value === "string" && row.value) {
			try {
				value = decryptValue(row.value, { logErrors: false });
			} catch {
				value = "";
			}
		}
		return { id: row.id, key: row.key, value };
	});
}

/**
 * The tenant's vault fingerprints under `key`, cached for a few minutes and
 * recomputed when the vault changes (see invalidateVaultFingerprints) or the
 * key does. Never throws: an unreadable vault matches nothing.
 */
export function vaultFingerprintsFor(tenantId: string, key: string, now = Date.now()): Promise<Map<string, VaultRef>> {
	if (!tenantId || !key) return Promise.resolve(new Map());
	const hit = cache.get(tenantId);
	if (hit && hit.key === key && now - hit.at < VAULT_FINGERPRINT_TTL_MS) return hit.map;
	const map = readVault(tenantId)
		.then((rows) => vaultFingerprintsOf(key, rows))
		.catch(() => {
			cache.delete(tenantId);
			return new Map<string, VaultRef>();
		});
	cache.set(tenantId, { at: now, key, map });
	return map;
}

/** Forgets cached maps: after a vault change on this pod, and in tests. */
export function invalidateVaultFingerprints(tenantId?: string): void {
	if (tenantId) cache.delete(tenantId);
	else cache.clear();
}
