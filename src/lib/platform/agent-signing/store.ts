import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { directorySignatureValid, jwkThumbprint, publicKeyOf, type PublishedKey } from "./directory";
import { RESERVED_SIGNER_NAMES, SIGNER_NAME, SIGNING_LIMITS, type SigningKeyRow } from "./types";

// SHIELD: agent request signing — an environment's signer name and its
// agents' public keys. The environment is always the caller's (the console's
// current config, or the API key's own); nothing in a request names another.

const LABEL = /^[A-Za-z0-9 ._:@/-]{1,100}$/;

const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

export async function getSigner(tenantId: string): Promise<{ name: string; updatedAt: string } | null> {
	const row = await prisma.agentSigner.findUnique({ where: { databaseConfigId: tenantId } });
	return row ? { name: row.name, updatedAt: row.updatedAt.toISOString() } : null;
}

export type NameResult = { ok: true; before: string | null; name: string } | { ok: false; error: "invalid" | "reserved" | "taken" };

/** Sets (or renames) the environment's signer. A rename changes the directory's address. */
export async function setSignerName(tenantId: string, raw: unknown, userId: string | null): Promise<NameResult> {
	const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
	if (!SIGNER_NAME.test(name) || name.includes("--")) return { ok: false, error: "invalid" };
	if (RESERVED_SIGNER_NAMES.has(name)) return { ok: false, error: "reserved" };
	const owner = await prisma.agentSigner.findUnique({ where: { name } });
	if (owner && owner.databaseConfigId !== tenantId) return { ok: false, error: "taken" };
	const before = await prisma.agentSigner.findUnique({ where: { databaseConfigId: tenantId } });
	try {
		await prisma.agentSigner.upsert({
			where: { databaseConfigId: tenantId },
			create: { databaseConfigId: tenantId, name, updatedByUserId: userId },
			update: { name, updatedByUserId: userId },
		});
	} catch (err) {
		if (isUniqueViolation(err)) return { ok: false, error: "taken" };
		throw err;
	}
	return { ok: true, before: before?.name ?? null, name };
}

/** The environment a signer name belongs to. */
export async function signerTenant(name: string): Promise<string | null> {
	if (!SIGNER_NAME.test(name)) return null;
	const row = await prisma.agentSigner.findUnique({ where: { name }, select: { databaseConfigId: true } });
	return row?.databaseConfigId ?? null;
}

export type RegisterInput = { publicKey: string; label: string; created: number; expires: number; signature: string };

export type RegisterResult =
	| { ok: true; keyId: string; created: boolean }
	| { ok: false; status: 400 | 409; error: "invalid" | "bad_signature" | "window" | "revoked" | "too_many" };

const intIn = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 1e11 ? v : null);

/** Reads a registration body: { publicKey, label?, directorySignature: { created, expires, signature } }. */
export function parseRegistration(body: unknown): RegisterInput | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	const b = body as Record<string, unknown>;
	const ds = b.directorySignature as Record<string, unknown> | undefined;
	if (!ds || typeof ds !== "object" || Array.isArray(ds)) return null;
	const created = intIn(ds.created);
	const expires = intIn(ds.expires);
	if (typeof b.publicKey !== "string" || created === null || expires === null || typeof ds.signature !== "string" || ds.signature.length > 200) return null;
	const label = b.label === undefined || b.label === null || b.label === "" ? "" : typeof b.label === "string" && LABEL.test(b.label) ? b.label : null;
	if (label === null) return null;
	return { publicKey: b.publicKey, label, created, expires, signature: ds.signature };
}

/**
 * Registers an agent's public key, or refreshes its directory signature. The
 * signature is checked against the key and the directory host before anything
 * is stored. A revoked key stays revoked.
 */
export async function registerKey(tenantId: string, authority: string, input: RegisterInput, now = new Date()): Promise<RegisterResult> {
	const key = publicKeyOf(input.publicKey);
	if (!key) return { ok: false, status: 400, error: "invalid" };
	const t = Math.floor(now.getTime() / 1000);
	const L = SIGNING_LIMITS;
	if (
		input.expires <= input.created ||
		input.created > t + L.futureSkewSeconds ||
		input.expires - input.created > L.directorySignatureMaxSeconds ||
		input.expires < t + L.directorySignatureMinRemainingSeconds
	) {
		return { ok: false, status: 400, error: "window" };
	}
	const keyId = jwkThumbprint(input.publicKey);
	if (!directorySignatureValid(key, authority, { created: input.created, expires: input.expires, keyId }, input.signature)) {
		return { ok: false, status: 400, error: "bad_signature" };
	}
	const data = {
		label: input.label,
		directorySignature: input.signature,
		signatureCreated: new Date(input.created * 1000),
		signatureExpires: new Date(input.expires * 1000),
		lastSeenAt: now,
	};
	const existing = await prisma.agentSigningKey.findUnique({ where: { databaseConfigId_keyId: { databaseConfigId: tenantId, keyId } } });
	if (existing) {
		if (existing.revokedAt) return { ok: false, status: 409, error: "revoked" };
		await prisma.agentSigningKey.update({ where: { id: existing.id }, data });
		return { ok: true, keyId, created: false };
	}
	const active = await prisma.agentSigningKey.count({ where: { databaseConfigId: tenantId, revokedAt: null } });
	if (active >= L.activeKeys) return { ok: false, status: 409, error: "too_many" };
	try {
		await prisma.agentSigningKey.create({ data: { databaseConfigId: tenantId, keyId, publicKey: input.publicKey, ...data } });
	} catch (err) {
		// Two registrations of one new key racing: the other one stored it.
		if (!isUniqueViolation(err)) throw err;
		return { ok: true, keyId, created: false };
	}
	return { ok: true, keyId, created: true };
}

/** The keys a directory lists now: not revoked, signature valid, most recently seen first, capped. */
export async function publishedKeys(tenantId: string, now = new Date()): Promise<PublishedKey[]> {
	return prisma.agentSigningKey.findMany({
		where: { databaseConfigId: tenantId, revokedAt: null, signatureExpires: { gt: now } },
		orderBy: { lastSeenAt: "desc" },
		take: SIGNING_LIMITS.directoryKeys,
		select: { keyId: true, publicKey: true, directorySignature: true, signatureCreated: true, signatureExpires: true },
	});
}

/** Every key of the environment, newest first, for the console. */
export async function listKeys(tenantId: string, now = new Date()): Promise<SigningKeyRow[]> {
	const rows = await prisma.agentSigningKey.findMany({ where: { databaseConfigId: tenantId }, orderBy: { createdAt: "desc" }, take: SIGNING_LIMITS.activeKeys * 2 });
	const published = new Set((await publishedKeys(tenantId, now)).map((k) => k.keyId));
	return rows.map((r) => ({
		id: r.id,
		keyId: r.keyId,
		label: r.label,
		signatureExpires: r.signatureExpires.toISOString(),
		lastSeenAt: r.lastSeenAt.toISOString(),
		createdAt: r.createdAt.toISOString(),
		revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
		published: published.has(r.keyId),
	}));
}

/** Revokes one of the environment's keys: it leaves the directory and can never be registered again here. */
export async function revokeKey(tenantId: string, id: string, userId: string | null, now = new Date()): Promise<{ keyId: string; label: string } | null> {
	const row = await prisma.agentSigningKey.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!row) return null;
	if (!row.revokedAt) await prisma.agentSigningKey.update({ where: { id: row.id }, data: { revokedAt: now, revokedByUserId: userId } });
	return { keyId: row.keyId, label: row.label };
}
