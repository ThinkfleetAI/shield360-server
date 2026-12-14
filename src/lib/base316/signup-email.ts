import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/auth";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emailReputation } from "@/lib/email-reputation";

// SHIELD: sign-up email policy (hosted SaaS) — defense in depth behind
// Base316's own sign-up rules. An organization is only created for an address
// that is (1) not disposable, not malformed and able to receive mail, and
// (2) verified: users.email_verified, which the sign-in flow sets when Google,
// GitHub, SSO or Base316 says the address is proven. A Base316 sign-in made
// before the address was confirmed leaves it unset, so the Base316 session is
// asked again here, and a newly confirmed address is recorded and let through
// without signing in again. The address is never logged.

const refuse = (err: string) => Response.json({ err }, { status: 403 });

async function verifiedNow(userId: string): Promise<boolean> {
	const user = await prisma.user.findUnique({ where: { id: userId }, select: { emailVerified: true } });
	if (user?.emailVerified) return true;

	const session = (await getServerSession(authOptions).catch(() => null)) as { base316Token?: string } | null;
	if (!session?.base316Token) return false;
	try {
		const { resolveSession } = await import("@/lib/base316/server");
		const profile = await resolveSession(session.base316Token);
		if (!profile.emailVerified) return false;
		await prisma.user.updateMany({ where: { id: userId, emailVerified: null }, data: { emailVerified: new Date() } });
		return true;
	} catch {
		// Base316 could not say: the row is still unverified, so this stays a no. The person can retry.
		return false;
	}
}

/** A 403 refusing to create an organization for this address, or null to go ahead. */
export async function signupEmailRefusal(input: { userId: string; email: string }): Promise<Response | null> {
	const m = getMessage();
	const reputation = await emailReputation(input.email || "");
	if (reputation.invalid || reputation.disposable || reputation.noMx) return refuse(m.ORGANISATION_EMAIL_NOT_ACCEPTED);
	if (!(await verifiedNow(input.userId))) return refuse(m.ORGANISATION_EMAIL_UNVERIFIED);
	return null;
}
