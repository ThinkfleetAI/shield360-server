// SHIELD: SAML and SCIM — ending somebody's sessions.
//
// Sessions are JWTs (auth.ts), so there is no session row to delete. Each
// token records when its holder signed in (`signedInAt`), and a user carries
// the moment their sessions were last revoked; the jwt callback refuses any
// token signed in before it, on the next request that reads the session.
//
// A token written before `signedInAt` existed counts as signed in at 0, so a
// revocation ends it too.

const db = async () => (await import("@/lib/prisma")).default;

export type SessionStamp = { signedInAt?: unknown; [key: string]: unknown };

/** Whether a token predates the user's last revocation. */
export function isSessionRevoked(token: SessionStamp, sessionsRevokedAt: Date | null | undefined): boolean {
	if (!sessionsRevokedAt) return false;
	const signedInAt = typeof token.signedInAt === "number" && Number.isFinite(token.signedInAt) ? token.signedInAt : 0;
	return signedInAt <= sessionsRevokedAt.getTime();
}

/** Ends every session the user holds, from now. */
export async function revokeUserSessions(userId: string, now = new Date()): Promise<void> {
	const prisma = await db();
	await prisma.user.update({ where: { id: userId }, data: { sessionsRevokedAt: now } });
}
