import { createHash, randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { OFFICE_ADDIN_HOSTS, OFFICE_ADDIN_TOKEN_PREFIX, looksLikeOfficeAddinToken, type OfficeAddinHost } from "@/constants/office-addin";

// SHIELD: Shield360 for Microsoft 365 — a person's sign-in from the add-in.
//
// The add-in opens /office-addin/connect.html in an Office dialog. That page
// is on this server, so the person signs in to Shield360 there the usual way
// (their company's identity provider when SSO is set up) and the page asks
// for a token for the environment they are working in. The token is 32
// random bytes; only its SHA-256 is stored, as API keys are. It expires, can
// be revoked from the add-in, and is worth nothing once its holder leaves the
// organisation, because every request works out their role again.

export const SESSION_DAYS = 30;
/** lastUsedAt is written at most this often per sign-in. */
const TOUCH_EVERY_MS = 5 * 60_000;

export type AddinSession = { id: string; userId: string; databaseConfigId: string; host: string };

export function hashAddinToken(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("hex");
}

export function newAddinToken(): string {
	return `${OFFICE_ADDIN_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function parseHost(value: unknown): OfficeAddinHost {
	return typeof value === "string" && (OFFICE_ADDIN_HOSTS as readonly string[]).includes(value) ? (value as OfficeAddinHost) : "unknown";
}

/**
 * SHIELD: security-first pricing — the plan's answer to one more monitored
 * mailbox (an Outlook sign-in): a 402 on Free past its mailboxes, else null.
 * A person who already has a live Outlook sign-in adds none. Never refuses on
 * a paid plan (the mailbox is billed) or self-hosted.
 */
export async function mailboxLimit(userId: string, organisationId: string): Promise<Response | null> {
	const { isCloudEdition } = await import("@/lib/edition");
	if (!isCloudEdition()) return null;
	const { checkPlanLimit, planLimitResponse, PlanLimitError, planLimitMessage } = await import("@/lib/billing/limits");
	const held = await Promise.resolve()
		.then(() => prisma.officeAddinSession.count({ where: { userId, host: "outlook", revokedAt: null, expiresAt: { gt: new Date() }, databaseConfig: { project: { organisationId } } } }))
		.catch(() => 0);
	const denial = await checkPlanLimit(organisationId, "mailboxes", held > 0 ? 0 : 1);
	if (!denial) return null;
	return planLimitResponse(new PlanLimitError(denial, await planLimitMessage(denial)));
}

export async function createAddinSession(
	userId: string,
	databaseConfigId: string,
	host: OfficeAddinHost,
	now = new Date()
): Promise<{ id: string; token: string; expiresAt: Date }> {
	const token = newAddinToken();
	const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
	const row = await prisma.officeAddinSession.create({
		data: { userId, databaseConfigId, host, tokenHash: hashAddinToken(token), expiresAt },
		select: { id: true },
	});
	return { id: row.id, token, expiresAt };
}

/** The live sign-in a token stands for, or null: unknown, revoked or expired. */
export async function findAddinSession(token: string, now = new Date()): Promise<AddinSession | null> {
	if (!looksLikeOfficeAddinToken(token)) return null;
	const row = await prisma.officeAddinSession.findUnique({
		where: { tokenHash: hashAddinToken(token) },
		select: { id: true, userId: true, databaseConfigId: true, host: true, expiresAt: true, revokedAt: true, lastUsedAt: true },
	});
	if (!row || row.revokedAt || row.expiresAt.getTime() <= now.getTime()) return null;
	if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
		await prisma.officeAddinSession.update({ where: { id: row.id }, data: { lastUsedAt: now } }).catch(() => undefined);
	}
	return { id: row.id, userId: row.userId, databaseConfigId: row.databaseConfigId, host: row.host };
}

/** Signs a token out. True when a live sign-in was revoked. */
export async function revokeAddinSession(token: string, now = new Date()): Promise<boolean> {
	if (!looksLikeOfficeAddinToken(token)) return false;
	const { count } = await prisma.officeAddinSession.updateMany({
		where: { tokenHash: hashAddinToken(token), revokedAt: null },
		data: { revokedAt: now },
	});
	return count > 0;
}
