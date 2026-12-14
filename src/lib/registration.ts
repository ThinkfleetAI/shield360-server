import prisma from "./prisma";
import { ensureOwnerWorkspace, withBootstrapLock } from "../../prisma/bootstrap-lib";

/**
 * Who may create an account with an email and password.
 *
 * An installation that owns its own users admits registration in two cases:
 *
 *   bootstrap   there are no users yet, and this account becomes the owner of
 *               the default organisation
 *   invited     an organisation has a pending invitation for this email
 *
 * Everyone else is refused, on the server, with REGISTRATION_CLOSED. Setting
 * SHIELD360_OPEN_REGISTRATION=true restores the old behaviour, where anybody
 * who can reach the server may create an account; that is not recommended.
 *
 * The decision and the insert happen in one transaction under the bootstrap
 * advisory lock (prisma/bootstrap-lib.js), which the seed's administrator
 * creation takes too. Two first registrations therefore cannot both find an
 * empty users table: the second waits, then sees the first's user.
 */

/** The error a refused registration carries; the sign-in form maps it to a message. */
export const REGISTRATION_CLOSED = "RegistrationClosed";

export type RegistrationMode = "bootstrap" | "invitation" | "open";

export function openRegistrationEnabled(
	env: Record<string, string | undefined> = process.env
): boolean {
	return env.SHIELD360_OPEN_REGISTRATION === "true";
}

/**
 * Which notice the /register page shows. Presentation only: the rule itself
 * is enforced in `admitRegistration`, where the answer cannot go stale.
 */
export async function registrationMode(): Promise<RegistrationMode> {
	if (openRegistrationEnabled()) return "open";
	const anyUser = await prisma.user.findFirst({ select: { id: true } });
	return anyUser ? "invitation" : "bootstrap";
}

/**
 * Whether somebody signing in through Google or GitHub for the first time may
 * have an account created. Only with an invitation (or open registration):
 * the installation's first owner is created with an email and password, or
 * from SHIELD360_ADMIN_EMAIL, so it owns the default organisation.
 */
export async function mayCreateFederatedAccount(email: string): Promise<boolean> {
	if (openRegistrationEnabled()) return true;
	const invitation = await prisma.organisationInvitedUser.findFirst({
		where: { email: { equals: email.toLowerCase().trim(), mode: "insensitive" } },
		select: { id: true },
	});
	return Boolean(invitation);
}

export type AdmittedRegistration = {
	user: { id: string; email: string; password: string | null } & Record<string, unknown>;
	/** True when this account became the installation's first owner. */
	bootstrap: boolean;
};

/**
 * Creates the user if this installation admits the registration, or throws.
 *
 * `email` must already be normalised and validated, and `passwordHash` hashed:
 * this decides admission and nothing else.
 */
export async function admitRegistration({
	email,
	passwordHash,
}: {
	email: string;
	passwordHash: string;
}): Promise<AdmittedRegistration> {
	return withBootstrapLock(prisma, async (tx: typeof prisma) => {
		const existing = await tx.user.findUnique({ where: { email } });
		if (existing) throw new Error("User already exists! Please signin!");

		const anyUser = await tx.user.findFirst({ select: { id: true } });
		if (!anyUser) {
			const user = await tx.user.create({
				data: { email, password: passwordHash, hasCompletedOnboarding: true },
			});
			await ensureOwnerWorkspace(tx, user.id);
			return { user, bootstrap: true };
		}

		if (!openRegistrationEnabled()) {
			const invitation = await tx.organisationInvitedUser.findFirst({
				where: { email: { equals: email, mode: "insensitive" } },
				select: { id: true },
			});
			if (!invitation) throw new Error(REGISTRATION_CLOSED);
		}

		const user = await tx.user.create({
			data: { email, password: passwordHash, hasCompletedOnboarding: false },
		});
		return { user, bootstrap: false };
	});
}
