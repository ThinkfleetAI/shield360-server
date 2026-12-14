import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getRuleSet } from "@/lib/security/rules/store";
import { readStoredFirewall, type FirewallSettings } from "./firewall";
import { edgeFirewallPolicy } from "./firewall-policy";
import { edgeSignInCaPolicy, liveRevocations, MAX_SIGN_IN_REVOKED, type RevokedSerial } from "./sign-in-ca";

// SHIELD: Edge firewall — the console's listeners, stored per environment
// (database configuration). Server only.

export async function getFirewallSettings(databaseConfigId: string): Promise<FirewallSettings> {
	const row = await prisma.edgeFirewallSettings.findUnique({ where: { databaseConfigId } });
	return readStoredFirewall(row ? { listeners: row.listeners } : { listeners: [] });
}

export async function saveFirewallSettings(databaseConfigId: string, userId: string, settings: FirewallSettings): Promise<FirewallSettings> {
	const listeners = settings.listeners as unknown as Prisma.InputJsonValue;
	await prisma.edgeFirewallSettings.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, listeners, updatedByUserId: userId },
		update: { listeners, updatedByUserId: userId },
	});
	return getFirewallSettings(databaseConfigId);
}

/**
 * The edgeFirewall section for an Edge instance of this environment. Throws
 * when the settings or the rule set cannot be read: the policy route then
 * fails, and Edge keeps the section it last had rather than lifting a rule.
 */
export async function edgeFirewallFor(databaseConfigId: string): Promise<Record<string, unknown> | undefined> {
	const [settings, stored] = await Promise.all([getFirewallSettings(databaseConfigId), getRuleSet(databaseConfigId)]);
	return edgeFirewallPolicy(settings, stored.version > 0 ? stored.set : null);
}

// SHIELD: L4 sign-in — the CA rotation request and revoked serials (sign-in-ca.ts).

/** The edgeSignInCa section for an Edge instance of this environment. Throws when unreadable (the policy route then fails). */
export async function edgeSignInCaFor(databaseConfigId: string, now = new Date()): Promise<Record<string, unknown> | undefined> {
	const row = await prisma.edgeFirewallSettings.findUnique({ where: { databaseConfigId }, select: { signInCaRotate: true, signInRevoked: true } });
	if (!row) return undefined;
	return edgeSignInCaPolicy(row.signInCaRotate, liveRevocations(row.signInRevoked, now));
}

export type SignInCaView = { rotatedAt: string | null; revoked: RevokedSerial[] };

export async function getSignInCa(databaseConfigId: string, now = new Date()): Promise<SignInCaView> {
	const row = await prisma.edgeFirewallSettings.findUnique({ where: { databaseConfigId }, select: { signInCaRotate: true, signInRevoked: true } });
	return { rotatedAt: row?.signInCaRotate ?? null, revoked: liveRevocations(row?.signInRevoked, now) };
}

/** Asks every Edge instance of the environment for a new sign-in CA; every certificate issued so far stops working. */
export async function rotateSignInCa(databaseConfigId: string, userId: string, now = new Date()): Promise<SignInCaView> {
	const rotate = now.toISOString();
	// A rotation makes every earlier revocation moot: the old CA is untrusted.
	const signInRevoked = [] as unknown as Prisma.InputJsonValue;
	await prisma.edgeFirewallSettings.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, signInCaRotate: rotate, signInRevoked, updatedByUserId: userId },
		update: { signInCaRotate: rotate, signInRevoked, updatedByUserId: userId },
	});
	return getSignInCa(databaseConfigId, now);
}

/** Revokes one certificate (its serial) on every Edge instance of the environment. */
export async function revokeSignInCertificate(databaseConfigId: string, userId: string, serial: string, now = new Date()): Promise<SignInCaView> {
	const row = await prisma.edgeFirewallSettings.findUnique({ where: { databaseConfigId }, select: { signInRevoked: true } });
	const live = liveRevocations(row?.signInRevoked, now).filter((r) => r.serial !== serial.toLowerCase());
	const next = [...live, { serial: serial.toLowerCase(), at: now.toISOString() }].slice(-MAX_SIGN_IN_REVOKED) as unknown as Prisma.InputJsonValue;
	await prisma.edgeFirewallSettings.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, signInRevoked: next, updatedByUserId: userId },
		update: { signInRevoked: next, updatedByUserId: userId },
	});
	return getSignInCa(databaseConfigId, now);
}
