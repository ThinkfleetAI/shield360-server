import { generateKeyPairSync, randomBytes, type JsonWebKey } from "crypto";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue, isEncrypted } from "@/utils/crypto";
import { IDP_LIMITS, IDP_PRESETS, type DiscoveryView, type IdentityProviderView, type IdpPreset, type ProviderInput } from "./model";

// SHIELD: identity-aware access — storage of identity providers and of the
// environment's Edge sign-in keys. Every read and write names the
// environment (databaseConfigId) the route resolved for the caller. Client
// secrets and keys are encrypted with the server's vault key (enc:v1) and are
// decrypted only to build the policy Edge reads with its collector token;
// no route returns them.

type ProviderRow = {
	id: string;
	slug: string;
	name: string;
	preset: string;
	issuer: string;
	clientId: string;
	clientSecretEncrypted: string | null;
	scopes: string[];
	groupsClaim: string;
	enabled: boolean;
	discovery: unknown;
	discoveredAt: Date | null;
	updatedAt: Date;
};

const discoveryOf = (raw: unknown): DiscoveryView | null => {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const d = raw as Record<string, unknown>;
	if (typeof d.authorizationEndpoint !== "string" || typeof d.tokenEndpoint !== "string" || typeof d.jwksUri !== "string") return null;
	return {
		authorizationEndpoint: d.authorizationEndpoint,
		tokenEndpoint: d.tokenEndpoint,
		jwksUri: d.jwksUri,
		endSessionEndpoint: typeof d.endSessionEndpoint === "string" ? d.endSessionEndpoint : null,
		pkceS256: typeof d.pkceS256 === "boolean" ? d.pkceS256 : null,
	};
};

export function toView(row: ProviderRow, usedBy = 0): IdentityProviderView {
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		preset: (IDP_PRESETS as readonly string[]).includes(row.preset) ? (row.preset as IdpPreset) : "generic",
		issuer: row.issuer,
		clientId: row.clientId,
		hasClientSecret: !!row.clientSecretEncrypted,
		scopes: row.scopes,
		groupsClaim: row.groupsClaim,
		enabled: row.enabled,
		discovery: discoveryOf(row.discovery),
		discoveredAt: row.discoveredAt ? row.discoveredAt.toISOString() : null,
		updatedAt: row.updatedAt.toISOString(),
		usedBy,
	};
}

/** The stored provider as the input a change is checked against (clientSecret: whether one is stored). */
export const inputOf = (row: ProviderRow): ProviderInput => ({
	slug: row.slug,
	name: row.name,
	preset: toView(row).preset,
	issuer: row.issuer,
	clientId: row.clientId,
	clientSecret: row.clientSecretEncrypted ? "stored" : null,
	scopes: row.scopes,
	groupsClaim: row.groupsClaim,
	enabled: row.enabled,
});

export async function listProviders(databaseConfigId: string): Promise<ProviderRow[]> {
	return (await prisma.edgeIdentityProvider.findMany({ where: { databaseConfigId }, orderBy: { createdAt: "asc" }, take: IDP_LIMITS.providers })) as ProviderRow[];
}

export async function getProvider(databaseConfigId: string, id: string): Promise<ProviderRow | null> {
	return (await prisma.edgeIdentityProvider.findFirst({ where: { id, databaseConfigId } })) as ProviderRow | null;
}

export class DuplicateProviderError extends Error {}
export class TooManyProvidersError extends Error {}

export async function createProvider(databaseConfigId: string, input: ProviderInput, discovery: DiscoveryView, userId: string): Promise<ProviderRow> {
	const count = await prisma.edgeIdentityProvider.count({ where: { databaseConfigId } });
	if (count >= IDP_LIMITS.providers) throw new TooManyProvidersError();
	if (await prisma.edgeIdentityProvider.findFirst({ where: { databaseConfigId, slug: input.slug }, select: { id: true } })) throw new DuplicateProviderError();
	return (await prisma.edgeIdentityProvider.create({
		data: {
			databaseConfigId,
			slug: input.slug,
			name: input.name,
			preset: input.preset,
			issuer: input.issuer,
			clientId: input.clientId,
			clientSecretEncrypted: input.clientSecret ? encryptValue(input.clientSecret) : null,
			scopes: input.scopes,
			groupsClaim: input.groupsClaim,
			enabled: input.enabled,
			discovery,
			discoveredAt: new Date(),
			createdByUserId: userId,
			updatedByUserId: userId,
		},
	})) as ProviderRow;
}

export async function updateProvider(databaseConfigId: string, id: string, input: ProviderInput, discovery: DiscoveryView | null, userId: string): Promise<ProviderRow | null> {
	const data: Record<string, unknown> = {
		name: input.name,
		preset: input.preset,
		issuer: input.issuer,
		clientId: input.clientId,
		scopes: input.scopes,
		groupsClaim: input.groupsClaim,
		enabled: input.enabled,
		updatedByUserId: userId,
	};
	if (input.clientSecret === null) data.clientSecretEncrypted = null;
	else if (typeof input.clientSecret === "string") data.clientSecretEncrypted = encryptValue(input.clientSecret);
	if (discovery) {
		data.discovery = discovery;
		data.discoveredAt = new Date();
	}
	const res = await prisma.edgeIdentityProvider.updateMany({ where: { id, databaseConfigId }, data });
	return res.count ? getProvider(databaseConfigId, id) : null;
}

export async function deleteProvider(databaseConfigId: string, id: string): Promise<boolean> {
	return (await prisma.edgeIdentityProvider.deleteMany({ where: { id, databaseConfigId } })).count > 0;
}

/** A secret read back, or null when it cannot be decrypted (never the stored ciphertext). */
function reveal(stored: string | null): string | null {
	if (!stored) return null;
	const plain = decryptValue(stored, { logErrors: false });
	return isEncrypted(plain) ? null : plain;
}

export function clientSecretOf(row: ProviderRow): string | null {
	return reveal(row.clientSecretEncrypted);
}

// ---------------------------------------------------------------- keys

export type AuthKeys = {
	sessionKey: string;
	pseudonymKey: string;
	assertionKid: string;
	/** PKCS#8 DER, base64. */
	assertionKey: string;
	publicKeys: JsonWebKey[];
	rotatedAt: string;
};

const MAX_PUBLIC_KEYS = 2;

function newSigningKey(): { kid: string; der: string; jwk: JsonWebKey } {
	const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const kid = randomBytes(9).toString("base64url");
	const jwk = { ...(publicKey.export({ format: "jwk" }) as JsonWebKey), kid, alg: "ES256", use: "sig" };
	return { kid, der: (privateKey.export({ format: "der", type: "pkcs8" }) as Buffer).toString("base64"), jwk };
}

type KeysRow = { sessionKeyEncrypted: string; pseudonymKeyEncrypted: string; assertionKid: string; assertionKeyEncrypted: string; assertionPublicKeys: unknown; rotatedAt: Date };

function keysOf(row: KeysRow): AuthKeys | null {
	const sessionKey = reveal(row.sessionKeyEncrypted);
	const pseudonymKey = reveal(row.pseudonymKeyEncrypted);
	const assertionKey = reveal(row.assertionKeyEncrypted);
	if (!sessionKey || !pseudonymKey || !assertionKey) return null;
	const publicKeys = Array.isArray(row.assertionPublicKeys) ? (row.assertionPublicKeys as JsonWebKey[]).slice(0, MAX_PUBLIC_KEYS) : [];
	return { sessionKey, pseudonymKey, assertionKid: row.assertionKid, assertionKey, publicKeys, rotatedAt: row.rotatedAt.toISOString() };
}

/** The public keys apps verify assertions with (none before the first sign-in rule is served). */
export async function publicKeys(databaseConfigId: string): Promise<{ keys: JsonWebKey[]; rotatedAt: string | null }> {
	const row = await prisma.edgeAuthKeys.findUnique({ where: { databaseConfigId } });
	if (!row) return { keys: [], rotatedAt: null };
	return { keys: Array.isArray(row.assertionPublicKeys) ? (row.assertionPublicKeys as JsonWebKey[]).slice(0, MAX_PUBLIC_KEYS) : [], rotatedAt: row.rotatedAt.toISOString() };
}

/** The environment's keys, made the first time they are needed. Throws when they cannot be read (the policy then fails, closed). */
export async function ensureKeys(databaseConfigId: string): Promise<AuthKeys> {
	const row = await prisma.edgeAuthKeys.findUnique({ where: { databaseConfigId } });
	if (row) {
		const keys = keysOf(row);
		if (!keys) throw new Error("Edge sign-in keys cannot be decrypted");
		return keys;
	}
	const k = newSigningKey();
	const data = {
		databaseConfigId,
		sessionKeyEncrypted: encryptValue(randomBytes(32).toString("base64")),
		pseudonymKeyEncrypted: encryptValue(randomBytes(32).toString("base64")),
		assertionKid: k.kid,
		assertionKeyEncrypted: encryptValue(k.der),
		assertionPublicKeys: [k.jwk] as unknown as object,
	};
	// Two policy reads at once make one set: the second insert is ignored and both read it back.
	await prisma.edgeAuthKeys.createMany({ data: [data], skipDuplicates: true });
	const made = await prisma.edgeAuthKeys.findUnique({ where: { databaseConfigId } });
	const keys = made ? keysOf(made) : null;
	if (!keys) throw new Error("Edge sign-in keys cannot be made");
	return keys;
}

/**
 * signing: a new assertion key; the previous public key stays published so
 * apps keep verifying assertions signed just before. sessions: a new session
 * key, which signs everyone out of every protected app.
 */
export async function rotateKeys(databaseConfigId: string, what: "signing" | "sessions", userId: string): Promise<void> {
	const current = await ensureKeys(databaseConfigId);
	const data: Record<string, unknown> = { rotatedAt: new Date(), rotatedByUserId: userId };
	if (what === "signing") {
		const k = newSigningKey();
		data.assertionKid = k.kid;
		data.assertionKeyEncrypted = encryptValue(k.der);
		data.assertionPublicKeys = [k.jwk, ...current.publicKeys.filter((j) => (j as { kid?: string }).kid !== k.kid)].slice(0, MAX_PUBLIC_KEYS);
	} else {
		data.sessionKeyEncrypted = encryptValue(randomBytes(32).toString("base64"));
	}
	await prisma.edgeAuthKeys.update({ where: { databaseConfigId }, data });
}
