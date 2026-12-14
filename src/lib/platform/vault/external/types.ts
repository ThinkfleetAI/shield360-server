// External secrets stores.
//
// A vault entry normally holds its value, encrypted, in Shield360. It can
// instead hold a *reference* — "the secret called X in the customer's AWS
// Secrets Manager" — and Shield360 fetches the value from there each time it
// is needed (behind a short cache). The value never lands in Shield360's
// storage, rotation in the customer's store takes effect on its own, and the
// customer's store keeps its own access log of every fetch.
//
// The reference is stored exactly where a value would be, encrypted the same
// way, so nothing reading the vault table can tell a reference from a value
// without decrypting it — and nothing that does not resolve references can
// leak one as if it were the secret.

export const EXTERNAL_PROVIDERS = ["aws", "hashicorp", "azure", "gcp"] as const;
export type ExternalProvider = (typeof EXTERNAL_PROVIDERS)[number];

export function isExternalProvider(value: unknown): value is ExternalProvider {
	return EXTERNAL_PROVIDERS.includes(value as ExternalProvider);
}

/** What a vault entry points at. */
export type SecretReference = {
	/** The ExternalSecretStore id. */
	store: string;
	/**
	 * The secret's name in that store: an AWS name or ARN, a Vault KV path,
	 * an Azure secret name, a GCP secret id.
	 */
	name: string;
	/** For a JSON secret, the one field to use. Omitted means the whole value. */
	field?: string;
	/** A specific version; omitted means the current one. */
	version?: string;
};

export const REFERENCE_PREFIX = "shield360-ref:v1:";

export function isReferenceValue(value: unknown): value is string {
	return typeof value === "string" && value.startsWith(REFERENCE_PREFIX);
}

const NAME_MAX = 512;

/** Checks a reference's shape; returns an error message or null. */
export function referenceProblem(ref: Partial<SecretReference>): string | null {
	if (!ref || typeof ref !== "object") return "A reference must be an object.";
	if (typeof ref.store !== "string" || !ref.store.trim()) return "Choose an external store.";
	if (typeof ref.name !== "string" || !ref.name.trim()) return "Enter the secret's name in the external store.";
	if (ref.name.length > NAME_MAX) return "The secret name is too long.";
	for (const key of ["field", "version"] as const) {
		const value = ref[key];
		if (value !== undefined && (typeof value !== "string" || value.length > 256)) {
			return `The ${key} must be a short string.`;
		}
	}
	return null;
}

export function encodeReference(ref: SecretReference): string {
	const clean: SecretReference = {
		store: ref.store.trim(),
		name: ref.name.trim(),
		...(ref.field?.trim() ? { field: ref.field.trim() } : {}),
		...(ref.version?.trim() ? { version: ref.version.trim() } : {}),
	};
	return `${REFERENCE_PREFIX}${JSON.stringify(clean)}`;
}

export function decodeReference(value: string): SecretReference | null {
	if (!isReferenceValue(value)) return null;
	try {
		const parsed = JSON.parse(value.slice(REFERENCE_PREFIX.length)) as SecretReference;
		return referenceProblem(parsed) ? null : parsed;
	} catch {
		return null;
	}
}

/** A configured store, with its credentials already decrypted. */
export type StoreConfig = {
	id: string;
	provider: ExternalProvider;
	settings: Record<string, unknown>;
	/** Parsed credential JSON; empty for ambient identity. */
	credentials: Record<string, string>;
};

/** One provider's way of fetching a secret's raw value. */
export interface ExternalSecretProvider {
	fetch(store: StoreConfig, ref: SecretReference): Promise<string>;
}

/** Raised for anything that stops a reference resolving. Never carries a value. */
export class ExternalSecretError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ExternalSecretError";
	}
}
