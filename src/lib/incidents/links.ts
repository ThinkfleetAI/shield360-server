import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import prisma from "@/lib/prisma";
import { appBaseUrl } from "@/lib/alerts/channels/format";

// SHIELD: incidents — signed, single-use, expiring acknowledge and resolve
// links in notifications, so whoever is paged can act from an email, Slack or
// Teams without signing in.
//
//   token = "v1." + base64url(payload) + "." + base64url(HMAC-SHA256(key, "v1." + payload))
//   payload = { i: incident id, a: action, n: nonce, e: expiry (unix seconds) }
//
// The key is derived from SHIELD360_INCIDENT_LINK_SECRET (else NEXTAUTH_SECRET,
// else SHIELD360_VAULT_ENCRYPTION_KEY) with a purpose label, so it is never
// the raw secret and cannot sign anything else. Without one no link is made.
//
// The signature is checked in constant time before anything is read from the
// database. The nonce's SHA-256 is stored (incident_action_tokens), never the
// nonce; using a link marks its row used in one conditional update, so a link
// works once even when two clicks race. Opening the link (GET) only shows a
// confirmation; the change is a POST, so a mail scanner that fetches every
// link acknowledges nothing.

export const INCIDENT_ACTIONS = ["acknowledge", "resolve"] as const;
export type IncidentAction = (typeof INCIDENT_ACTIONS)[number];

export const LINK_TTL_HOURS = 24;
export const INCIDENT_ACTION_PATH = "/api/alerting/incident-action";

const PURPOSE = "shield360-incident-links-v1";

export function linkKey(env: Record<string, string | undefined> = process.env): Buffer | null {
	const secret = env.SHIELD360_INCIDENT_LINK_SECRET || env.NEXTAUTH_SECRET || env.SHIELD360_VAULT_ENCRYPTION_KEY;
	if (!secret) return null;
	return createHash("sha256").update(`${PURPOSE}:${secret}`).digest();
}

const b64url = (buf: Buffer) => buf.toString("base64url");
const hashNonce = (nonce: string) => createHash("sha256").update(nonce).digest("hex");

export type LinkPayload = { incidentId: string; action: IncidentAction; nonce: string; expiresAt: Date };

export function signToken(payload: LinkPayload, key: Buffer): string {
	const body = b64url(Buffer.from(JSON.stringify({ i: payload.incidentId, a: payload.action, n: payload.nonce, e: Math.floor(payload.expiresAt.getTime() / 1000) })));
	const signed = `v1.${body}`;
	return `${signed}.${b64url(createHmac("sha256", key).update(signed).digest())}`;
}

export type VerifyFailure = "malformed" | "signature" | "expired";

/** The payload of a well-signed, unexpired token, or why it is not one. */
export function verifyToken(token: unknown, key: Buffer, now = new Date()): [VerifyFailure | null, LinkPayload | null] {
	if (typeof token !== "string" || token.length > 1024) return ["malformed", null];
	const parts = token.split(".");
	if (parts.length !== 3 || parts[0] !== "v1" || !/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[A-Za-z0-9_-]+$/.test(parts[2])) return ["malformed", null];
	const expected = createHmac("sha256", key).update(`v1.${parts[1]}`).digest();
	const given = Buffer.from(parts[2], "base64url");
	if (given.length !== expected.length || !timingSafeEqual(given, expected)) return ["signature", null];
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
	} catch {
		return ["malformed", null];
	}
	const { i, a, n, e } = raw || {};
	if (
		typeof i !== "string" ||
		!/^[A-Za-z0-9_-]{1,64}$/.test(i) ||
		!(INCIDENT_ACTIONS as readonly unknown[]).includes(a) ||
		typeof n !== "string" ||
		!/^[A-Za-z0-9_-]{16,64}$/.test(n) ||
		typeof e !== "number" ||
		!Number.isInteger(e)
	) {
		return ["malformed", null];
	}
	const expiresAt = new Date(e * 1000);
	if (expiresAt <= now) return ["expired", null];
	return [null, { incidentId: i, action: a as IncidentAction, nonce: n, expiresAt }];
}

export type Recipient = { type: "user" | "channel"; id: string };

/**
 * A link that does `action` to the incident once, for `recipient`, valid for
 * LINK_TTL_HOURS. Null when this deployment cannot sign links or has no
 * public address.
 */
export async function createActionLink(
	incident: { id: string; organisationId: string },
	action: IncidentAction,
	recipient: Recipient,
	now = new Date(),
	env: Record<string, string | undefined> = process.env
): Promise<string | null> {
	const key = linkKey(env);
	const base = appBaseUrl(env);
	if (!key || !base) return null;
	const nonce = b64url(randomBytes(24));
	const expiresAt = new Date(now.getTime() + LINK_TTL_HOURS * 3_600_000);
	await prisma.incidentActionToken.create({
		data: {
			organisationId: incident.organisationId,
			incidentId: incident.id,
			action,
			nonceHash: hashNonce(nonce),
			recipientType: recipient.type,
			recipientId: recipient.id,
			expiresAt,
		},
	});
	return `${base}${INCIDENT_ACTION_PATH}?token=${encodeURIComponent(signToken({ incidentId: incident.id, action, nonce, expiresAt }, key))}`;
}

export type ConsumedLink = { incidentId: string; organisationId: string; action: IncidentAction; recipientType: string; recipientId: string };

/** The link's row, if it exists and has not been used or expired. Reads only. */
export async function findUsableLink(payload: LinkPayload, now = new Date()) {
	return prisma.incidentActionToken.findFirst({
		where: { nonceHash: hashNonce(payload.nonce), incidentId: payload.incidentId, action: payload.action, usedAt: null, expiresAt: { gt: now } },
	});
}

/** Marks the link used; only one caller can. Returns what it was for, or null. */
export async function consumeLink(payload: LinkPayload, now = new Date()): Promise<ConsumedLink | null> {
	const row = await findUsableLink(payload, now);
	if (!row) return null;
	const { count } = await prisma.incidentActionToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
	if (count !== 1) return null;
	return { incidentId: row.incidentId, organisationId: row.organisationId, action: row.action as IncidentAction, recipientType: row.recipientType, recipientId: row.recipientId };
}
