import { randomBytes, randomInt } from "crypto";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { pairingCodeHash } from "./device-keys";
import { registerDevice, type DeviceScope, type RegistrableTrust } from "./device-registry";

// SHIELD: trusted device keys — pairing a kiosk.
//
// 1. The kiosk makes its key pair and calls POST /api/devices/pairings with
//    the app's public browser key, its public key, a label and a signature
//    proving it holds the private key. It gets { pairingId, code, expiresAt }.
// 2. It shows the 6-digit code. Someone signed in to the app types it in,
//    and the app's server calls POST /api/devices/pairings/confirm with its
//    API key, the code and the user's pseudonymous id. The kiosk's key is
//    registered for that user.
// 3. The kiosk polls GET /api/devices/pairings/<pairingId> and learns its kid.
//
// A code lives 10 minutes, works once and is kept only as an HMAC keyed by a
// server secret and the environment. Six digits are few, so guessing is
// capped where it can be: each wrong code tried in an environment counts
// against every pending pairing there, and a pairing that has seen
// MAX_ATTEMPTS wrong codes ends (the kiosk asks for a new one). At most
// MAX_PENDING pairings wait per environment, so one guess matches with a
// probability of at most MAX_PENDING in a million, and a code survives at most
// MAX_ATTEMPTS guesses. The routes add rate limits per key, per address and
// per environment on top.

export const PAIRING_TTL_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 5;
export const MAX_PENDING = 20;
/** Confirmed and ended pairings are kept this long for the kiosk's last poll, then deleted. */
const KEEP_MS = 60 * 60_000;

export const PAIRING_ID = /^[A-Za-z0-9_-]{22}$/;
export const PAIRING_CODE = /^[0-9]{6}$/;
export const isPairingId = (v: unknown): v is string => typeof v === "string" && PAIRING_ID.test(v);

const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");
const ended = (id: string) => `used:${id}`;

export type CreatePairingResult = { ok: true; pairingId: string; code: string; expiresAt: Date } | { ok: false; error: "too_many" };

export async function createPairing(input: { databaseConfigId: string; browserKeyId: string; publicKey: string; label: string }, now = new Date()): Promise<CreatePairingResult> {
	const { databaseConfigId } = input;
	await prisma.edgeDevicePairing.deleteMany({ where: { databaseConfigId, expiresAt: { lt: new Date(now.getTime() - KEEP_MS) } } });
	const pending = await prisma.edgeDevicePairing.count({ where: { databaseConfigId, status: "pending", expiresAt: { gt: now }, attempts: { lt: MAX_ATTEMPTS } } });
	if (pending >= MAX_PENDING) return { ok: false, error: "too_many" };
	// Free the codes of pairings that ended without being confirmed.
	const stale = await prisma.edgeDevicePairing.findMany({
		where: { databaseConfigId, status: "pending", OR: [{ expiresAt: { lte: now } }, { attempts: { gte: MAX_ATTEMPTS } }], NOT: { codeHash: { startsWith: "used:" } } },
		select: { id: true },
		take: 200,
	});
	for (const s of stale) await prisma.edgeDevicePairing.update({ where: { id: s.id }, data: { codeHash: ended(s.id) } });
	const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
	for (let i = 0; i < 5; i++) {
		const id = randomBytes(16).toString("base64url");
		const code = newCode();
		try {
			await prisma.edgeDevicePairing.create({
				data: { id, databaseConfigId, browserKeyId: input.browserKeyId, codeHash: pairingCodeHash(databaseConfigId, code), publicKey: input.publicKey, label: input.label, expiresAt },
			});
			return { ok: true, pairingId: id, code, expiresAt };
		} catch (err) {
			// The code is already showing on another kiosk of the environment: draw again.
			if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") continue;
			throw err;
		}
	}
	return { ok: false, error: "too_many" };
}

export type ConfirmInput = { code: string; userRef: string; label?: string; scope: DeviceScope; expiresAt: Date; trust?: RegistrableTrust };
export type ConfirmResult = { ok: true; kid: string; label: string } | { ok: false; error: "invalid" | "revoked" | "too_many" };

/** Confirms a code for a user: registers the kiosk's key, once. */
export async function confirmPairing(databaseConfigId: string, input: ConfirmInput, now = new Date()): Promise<ConfirmResult> {
	const codeHash = pairingCodeHash(databaseConfigId, input.code);
	const pairing = await prisma.edgeDevicePairing.findUnique({ where: { databaseConfigId_codeHash: { databaseConfigId, codeHash } } });
	const usable = pairing && pairing.status === "pending" && pairing.expiresAt > now && pairing.attempts < MAX_ATTEMPTS;
	if (!pairing || !usable) {
		// A wrong code counts against every pairing still waiting in the environment.
		await prisma.edgeDevicePairing.updateMany({ where: { databaseConfigId, status: "pending", expiresAt: { gt: now } }, data: { attempts: { increment: 1 } } });
		return { ok: false, error: "invalid" };
	}
	// Single use: only the request that moves it out of pending goes on.
	const claimed = await prisma.edgeDevicePairing.updateMany({
		where: { id: pairing.id, databaseConfigId, status: "pending", codeHash },
		data: { status: "confirmed", codeHash: ended(pairing.id), confirmedAt: now },
	});
	if (claimed.count !== 1) return { ok: false, error: "invalid" };
	const label = input.label || pairing.label;
	const result = await registerDevice(
		databaseConfigId,
		{ publicKey: pairing.publicKey, userRef: input.userRef, label, trust: input.trust ?? "software", expiresAt: input.expiresAt, ...input.scope },
		now
	);
	if (!result.ok) {
		// Nothing was registered: the pairing ends without a device, and the kiosk starts over.
		await prisma.edgeDevicePairing.update({ where: { id: pairing.id }, data: { status: "pending", attempts: MAX_ATTEMPTS } });
		return { ok: false, error: result.error };
	}
	await prisma.edgeDevicePairing.update({ where: { id: pairing.id }, data: { deviceId: result.kid } });
	return { ok: true, kid: result.kid, label };
}

export type PairingState = { status: "pending" | "confirmed" | "expired"; kid?: string; expiresAt: string };

/** What the kiosk's poll sees. Null when the environment has no such pairing. */
export async function pairingState(id: string, databaseConfigId: string, now = new Date()): Promise<PairingState | null> {
	const p = await prisma.edgeDevicePairing.findUnique({ where: { id }, select: { databaseConfigId: true, status: true, deviceId: true, expiresAt: true, attempts: true } });
	if (!p || p.databaseConfigId !== databaseConfigId) return null;
	const expiresAt = p.expiresAt.toISOString();
	if (p.status === "confirmed" && p.deviceId) return { status: "confirmed", kid: p.deviceId, expiresAt };
	if (p.status === "confirmed") return { status: "pending", expiresAt };
	if (p.expiresAt <= now || p.attempts >= MAX_ATTEMPTS) return { status: "expired", expiresAt };
	return { status: "pending", expiresAt };
}
