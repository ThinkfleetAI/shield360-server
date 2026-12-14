import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";

// SHIELD: protection triangle — the environment's key for Edge's signed
// context header (X-Shield360-Edge-Context) and the app's signed verdicts
// (X-Shield360-Verdict). Created on first use and stored encrypted; it
// reaches Edge in the platform policy (edgeContext) and the SDKs in their
// signed RASP config (edgeContext), never through any other API. A rotation
// keeps the previous key verifying until the next one. Server only.

export type ContextKey = { kid: string; key: string };

const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const newKey = (): ContextKey => ({ kid: randomBytes(4).toString("hex"), key: randomBytes(32).toString("base64url") });

/** The keys in force (current first, then the previous one), created when there are none. */
export async function contextKeysFor(databaseConfigId: string): Promise<ContextKey[]> {
	let row = await prisma.edgeContextKey.findUnique({ where: { databaseConfigId } });
	if (!row) {
		const k = newKey();
		row = await prisma.edgeContextKey.upsert({ where: { databaseConfigId }, create: { databaseConfigId, kid: k.kid, secret: encryptValue(k.key) }, update: {} });
	}
	const out: ContextKey[] = [];
	const current = decryptValue(row.secret, { logErrors: false });
	if (KEY_RE.test(current)) out.push({ kid: row.kid, key: current });
	if (row.previousKid && row.previousSecret) {
		const prev = decryptValue(row.previousSecret, { logErrors: false });
		if (KEY_RE.test(prev)) out.push({ kid: row.previousKid, key: prev });
	}
	return out;
}

/** Rotates the key; the old one keeps verifying until the next rotation. */
export async function rotateContextKey(databaseConfigId: string): Promise<void> {
	const row = await prisma.edgeContextKey.findUnique({ where: { databaseConfigId } });
	const k = newKey();
	await prisma.edgeContextKey.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, kid: k.kid, secret: encryptValue(k.key) },
		update: { kid: k.kid, secret: encryptValue(k.key), previousKid: row?.kid ?? null, previousSecret: row?.secret ?? null, rotatedAt: new Date() },
	});
}

/** The policy's edgeContext section (Edge) and the RASP config's (SDKs), or undefined when no key can be read. */
export async function edgeContextSection(databaseConfigId: string): Promise<{ keys: ContextKey[] } | undefined> {
	const keys = await contextKeysFor(databaseConfigId);
	return keys.length ? { keys } : undefined;
}
