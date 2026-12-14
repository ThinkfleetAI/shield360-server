import { createHash, randomBytes, timingSafeEqual } from "crypto";

// SHIELD: SCIM — the organisation's bearer tokens.
//
// A token is shown once, when it is created, and only its SHA-256 is kept.
// One token is live at a time: creating a new one (rotation) revokes the
// others, so a token an administrator has lost track of stops working the
// moment they make a replacement.

const db = async () => (await import("@/lib/prisma")).default;

const PREFIX = "s360_scim_";

export const hashScimToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

export type ScimTokenSummary = {
	id: string;
	hint: string;
	createdAt: string;
	lastUsedAt: string | null;
	revokedAt: string | null;
};

export async function listScimTokens(organisationId: string): Promise<ScimTokenSummary[]> {
	const prisma = await db();
	const rows = await prisma.scimToken.findMany({
		where: { organisationId },
		orderBy: { createdAt: "desc" },
		take: 20,
		select: { id: true, hint: true, createdAt: true, lastUsedAt: true, revokedAt: true },
	});
	return rows.map((r) => ({
		id: r.id,
		hint: r.hint,
		createdAt: r.createdAt.toISOString(),
		lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
		revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
	}));
}

/** Creates a token and revokes every other live one. Returns the token, which is never readable again. */
export async function rotateScimToken(organisationId: string, createdByUserId: string | null): Promise<{ id: string; token: string; revoked: number }> {
	const token = `${PREFIX}${randomBytes(32).toString("base64url")}`;
	const prisma = await db();
	const [revoked, created] = await prisma.$transaction([
		prisma.scimToken.updateMany({ where: { organisationId, revokedAt: null }, data: { revokedAt: new Date() } }),
		prisma.scimToken.create({
			data: { organisationId, tokenHash: hashScimToken(token), hint: token.slice(-4), createdByUserId },
			select: { id: true },
		}),
	]);
	return { id: created.id, token, revoked: revoked.count };
}

export async function revokeScimToken(organisationId: string, id: string): Promise<boolean> {
	const prisma = await db();
	const result = await prisma.scimToken.updateMany({ where: { id, organisationId, revokedAt: null }, data: { revokedAt: new Date() } });
	return result.count > 0;
}

export type ScimCaller = { organisationId: string; tokenId: string; hint: string };

/** The bearer token from an Authorization header, or null. */
export function bearerToken(request: Request): string | null {
	const header = request.headers.get("authorization") || "";
	const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
	return match ? match[1] : null;
}

/**
 * The organisation a request's SCIM token belongs to, or null.
 *
 * Looked up by hash, then compared in constant time, so neither the lookup
 * nor the comparison says how much of a guess was right.
 */
export async function authenticateScim(request: Request): Promise<ScimCaller | null> {
	const token = bearerToken(request);
	if (!token || !token.startsWith(PREFIX) || token.length > 200) return null;
	const presented = Buffer.from(hashScimToken(token), "hex");
	const prisma = await db();
	const row = await prisma.scimToken.findUnique({
		where: { tokenHash: presented.toString("hex") },
		select: { id: true, organisationId: true, tokenHash: true, hint: true, revokedAt: true, lastUsedAt: true },
	});
	if (!row || row.revokedAt) return null;
	const stored = Buffer.from(row.tokenHash, "hex");
	if (stored.length !== presented.length || !timingSafeEqual(stored, presented)) return null;
	// Last use is recorded at most once a minute, not on every request.
	if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
		await prisma.scimToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
	}
	return { organisationId: row.organisationId, tokenId: row.id, hint: row.hint };
}
