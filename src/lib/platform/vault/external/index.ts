import prisma from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/audit/route";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { consoleLog } from "@/utils/log";
import { fetchExternalSecret } from "./providers";
import {
	ExternalSecretError,
	decodeReference,
	isExternalProvider,
	isReferenceValue,
	type ExternalProvider,
	type SecretReference,
	type StoreConfig,
} from "./types";

export * from "./types";

// Resolving vault references against customers' own secrets stores.
//
// Tenancy is enforced here, not trusted from the reference: a reference names
// a store id, and that store is looked up *within the tenant the secret was
// read for*. A reference copied into another tenant's vault, or one naming a
// store that belongs to someone else, resolves to nothing.

const DEFAULT_CACHE_SECONDS = 60;
const MAX_CACHE_SECONDS = 300;

type Cached = { value: string; expires: number };
const cache = new Map<string, Cached>();

function cacheKey(tenantId: string, ref: SecretReference) {
	return JSON.stringify([tenantId, ref.store, ref.name, ref.field || "", ref.version || ""]);
}

function cacheSeconds(settings: Record<string, unknown>) {
	const n = Number(settings.cacheSeconds);
	return Number.isFinite(n) && n >= 0 ? Math.min(MAX_CACHE_SECONDS, n) : DEFAULT_CACHE_SECONDS;
}

/** Drops cached values, for one store or all of them. */
export function invalidateExternalSecretCache(storeId?: string) {
	if (!storeId) return cache.clear();
	for (const key of Array.from(cache.keys())) {
		if ((JSON.parse(key) as string[])[1] === storeId) cache.delete(key);
	}
}

function parseCredentials(encrypted: string | null): Record<string, string> {
	if (!encrypted) return {};
	try {
		const parsed = JSON.parse(decryptValue(encrypted, { logErrors: false }));
		return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
	} catch {
		return {};
	}
}

async function loadStore(tenantId: string, storeId: string): Promise<StoreConfig | null> {
	const row = await prisma.externalSecretStore.findFirst({
		where: { id: storeId, databaseConfigId: tenantId },
	});
	if (!row || !isExternalProvider(row.provider)) return null;
	return {
		id: row.id,
		provider: row.provider,
		settings: (row.settings as Record<string, unknown>) || {},
		credentials: parseCredentials(row.credentials),
	};
}

export type ResolveContext = {
	/** The tenant the secret was read for. Required: there is no default. */
	tenantId: string;
	/** The vault entry, for the audit trail. */
	secretId?: string;
	secretKey?: string;
	/** Who asked: "sdk", "connector", "ui". */
	via: string;
};

/**
 * The value to use for a stored vault value: itself, or — for a reference —
 * what the external store holds now.
 */
export async function resolveVaultValue(value: string, context: ResolveContext): Promise<string> {
	if (!isReferenceValue(value)) return value;
	const ref = decodeReference(value);
	if (!ref) throw new ExternalSecretError("This vault entry's reference is damaged; edit and save it again.");
	if (!context.tenantId) throw new ExternalSecretError("An external secret was read without a tenant.");

	const key = cacheKey(context.tenantId, ref);
	const hit = cache.get(key);
	const audit = (outcome: "ok" | "cached" | "error", provider?: ExternalProvider, error?: string) => {
		// Names and outcomes only — never the value.
		const entry = {
			event: "vault.external.read",
			tenantId: context.tenantId,
			storeId: ref.store,
			provider,
			secretName: ref.name,
			field: ref.field,
			vaultSecretId: context.secretId,
			vaultKey: context.secretKey,
			via: context.via,
			outcome,
			...(error ? { error } : {}),
		};
		consoleLog(JSON.stringify(entry));
		void recordAuditEvent({
			action: entry.event,
			targetType: "vault_secret",
			targetId: context.secretId,
			metadata: entry,
		}).catch(() => undefined);
	};

	if (hit && hit.expires > Date.now()) {
		audit("cached");
		return hit.value;
	}

	const store = await loadStore(context.tenantId, ref.store);
	if (!store) {
		audit("error", undefined, "store not found");
		throw new ExternalSecretError("The external store this entry points at no longer exists.");
	}
	try {
		const resolved = await fetchExternalSecret(store, ref);
		const ttl = cacheSeconds(store.settings);
		if (ttl > 0) cache.set(key, { value: resolved, expires: Date.now() + ttl * 1000 });
		audit("ok", store.provider);
		return resolved;
	} catch (error) {
		const message = error instanceof ExternalSecretError ? error.message : "The external store could not be read.";
		audit("error", store.provider, message);
		throw new ExternalSecretError(message);
	}
}

/**
 * Resolves every reference among vault rows. A row whose reference cannot be
 * resolved gets an empty value and says why, rather than failing the others.
 */
export async function resolveVaultRows<T extends { id?: string; key?: string; value?: unknown }>(
	rows: T[],
	context: Omit<ResolveContext, "secretId" | "secretKey">
): Promise<(T & { resolutionError?: string })[]> {
	return Promise.all(
		rows.map(async (row) => {
			if (!isReferenceValue(row.value)) return row;
			try {
				const value = await resolveVaultValue(row.value as string, {
					...context,
					secretId: row.id,
					secretKey: row.key,
				});
				return { ...row, value };
			} catch (error) {
				return { ...row, value: "", resolutionError: (error as Error).message };
			}
		})
	);
}

// ---------------------------------------------------------------- stores

export type StoreInput = {
	name: string;
	provider: ExternalProvider;
	settings: Record<string, unknown>;
	/** Present to set credentials; null to clear them; absent to leave them. */
	credentials?: Record<string, string> | null;
};

/** Settings each provider may carry; anything else is dropped. */
const SETTING_KEYS: Record<ExternalProvider, string[]> = {
	aws: ["region", "roleArn", "externalId", "cacheSeconds"],
	hashicorp: [
		"address",
		"mount",
		"namespace",
		"authMethod",
		"kubernetesRole",
		"kubernetesMount",
		"allowHttp",
		"allowPrivateNetwork",
		"cacheSeconds",
	],
	azure: ["vaultUrl", "cacheSeconds"],
	gcp: ["projectId", "cacheSeconds"],
};

const CREDENTIAL_KEYS: Record<ExternalProvider, string[]> = {
	aws: ["accessKeyId", "secretAccessKey", "sessionToken"],
	hashicorp: ["token"],
	azure: ["tenantId", "clientId", "clientSecret"],
	gcp: ["serviceAccountJson"],
};

function pick(source: Record<string, unknown> | null | undefined, keys: string[]) {
	const out: Record<string, unknown> = {};
	for (const key of keys) {
		const value = source?.[key];
		if (value === undefined || value === null || value === "") continue;
		out[key] = typeof value === "string" ? value.trim() : value;
	}
	return out;
}

/** A store as the UI sees it: which credentials are set, never what they are. */
export type PublicStore = {
	id: string;
	name: string;
	provider: ExternalProvider;
	settings: Record<string, unknown>;
	credentialFields: string[];
	createdAt: Date;
	updatedAt: Date;
};

function toPublic(row: {
	id: string;
	name: string;
	provider: string;
	settings: unknown;
	credentials: string | null;
	createdAt: Date;
	updatedAt: Date;
}): PublicStore {
	return {
		id: row.id,
		name: row.name,
		provider: row.provider as ExternalProvider,
		settings: (row.settings as Record<string, unknown>) || {},
		credentialFields: Object.keys(parseCredentials(row.credentials)),
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

export async function listStores(tenantId: string): Promise<PublicStore[]> {
	const rows = await prisma.externalSecretStore.findMany({
		where: { databaseConfigId: tenantId },
		orderBy: { name: "asc" },
	});
	return rows.map(toPublic);
}

function validate(input: Partial<StoreInput>): string | null {
	if (!input.name || typeof input.name !== "string" || !input.name.trim()) return "Name the store.";
	if (input.name.length > 100) return "The name is too long.";
	if (!isExternalProvider(input.provider)) return "Choose AWS, HashiCorp Vault, Azure or GCP.";
	return null;
}

export async function createStore(tenantId: string, userId: string, input: StoreInput): Promise<PublicStore> {
	const problem = validate(input);
	if (problem) throw new ExternalSecretError(problem);
	const credentials = pick(input.credentials || {}, CREDENTIAL_KEYS[input.provider]);
	const row = await prisma.externalSecretStore.create({
		data: {
			databaseConfigId: tenantId,
			name: input.name.trim(),
			provider: input.provider,
			settings: pick(input.settings, SETTING_KEYS[input.provider]) as object,
			credentials: Object.keys(credentials).length ? encryptValue(JSON.stringify(credentials)) : null,
			createdByUserId: userId,
		},
	});
	return toPublic(row);
}

export async function updateStore(
	tenantId: string,
	storeId: string,
	input: Partial<StoreInput>
): Promise<PublicStore> {
	const existing = await prisma.externalSecretStore.findFirst({ where: { id: storeId, databaseConfigId: tenantId } });
	if (!existing || !isExternalProvider(existing.provider)) throw new ExternalSecretError("Store not found.");
	const provider = existing.provider;
	let credentials: string | null | undefined;
	if (input.credentials === null) credentials = null;
	else if (input.credentials) {
		// Merge: a form that leaves a secret field blank keeps what was saved.
		const merged = {
			...parseCredentials(existing.credentials),
			...pick(input.credentials, CREDENTIAL_KEYS[provider]),
		};
		credentials = Object.keys(merged).length ? encryptValue(JSON.stringify(merged)) : null;
	}
	const row = await prisma.externalSecretStore.update({
		where: { id: existing.id },
		data: {
			...(input.name?.trim() ? { name: input.name.trim() } : {}),
			...(input.settings ? { settings: pick(input.settings, SETTING_KEYS[provider]) as object } : {}),
			...(credentials !== undefined ? { credentials } : {}),
		},
	});
	invalidateExternalSecretCache(storeId);
	return toPublic(row);
}

export async function deleteStore(tenantId: string, storeId: string): Promise<boolean> {
	const { count } = await prisma.externalSecretStore.deleteMany({ where: { id: storeId, databaseConfigId: tenantId } });
	invalidateExternalSecretCache(storeId);
	return count > 0;
}

/**
 * Tries to read one secret through a store, reporting only whether it worked
 * and how long it took — the value is never returned.
 */
export async function testStore(
	tenantId: string,
	storeId: string,
	ref: Omit<SecretReference, "store">
): Promise<{ ok: boolean; latencyMs: number; message?: string }> {
	const started = Date.now();
	const store = await loadStore(tenantId, storeId);
	if (!store) return { ok: false, latencyMs: 0, message: "Store not found." };
	try {
		await fetchExternalSecret(store, { ...ref, store: storeId });
		return { ok: true, latencyMs: Date.now() - started };
	} catch (error) {
		return {
			ok: false,
			latencyMs: Date.now() - started,
			message: error instanceof ExternalSecretError ? error.message : "The store could not be read.",
		};
	}
}
