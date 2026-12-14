// SHIELD: security — whether a federated sign-in proved the email it carries.
//
// An existing Shield360 account is matched to a Google, GitHub or OIDC
// sign-in by email. That is only safe when the provider has verified the
// address: otherwise anybody who can put a victim's address on an account at
// some provider (an unverified GitHub email, an OIDC issuer that lets users
// edit their email) signs in as the victim. A new account inherits the
// invitations sent to its address, so it needs the same proof.
//
//   - Google and OIDC: the `email_verified` claim must be true.
//   - GitHub: its profile does not say; /user/emails must list the address as
//     both verified and primary (the default `user:email` scope covers it).
//   - Base316 says so itself (`emailVerified`), checked where it signs in.

type Fetch = typeof fetch;

export const FEDERATED_EMAIL_PROVIDERS = ["google", "github", "sso"] as const;

function claimTrue(value: unknown): boolean {
	return value === true || value === "true";
}

/** GitHub's own record of the address: verified and primary, or nothing. */
export async function githubEmailVerified(accessToken: string | undefined, email: string, fetchImpl: Fetch = fetch): Promise<boolean> {
	if (!accessToken) return false;
	try {
		const response = await fetchImpl("https://api.github.com/user/emails", {
			headers: {
				Authorization: `Bearer ${accessToken}`,
				Accept: "application/vnd.github+json",
				"User-Agent": "Shield360",
			},
			cache: "no-store",
		});
		if (!response.ok) return false;
		const emails = (await response.json()) as unknown;
		if (!Array.isArray(emails)) return false;
		const wanted = email.trim().toLowerCase();
		return emails.some(
			(entry) =>
				!!entry &&
				typeof entry === "object" &&
				typeof (entry as { email?: unknown }).email === "string" &&
				(entry as { email: string }).email.trim().toLowerCase() === wanted &&
				(entry as { verified?: unknown }).verified === true &&
				(entry as { primary?: unknown }).primary === true
		);
	} catch {
		return false;
	}
}

/**
 * Whether the provider verified `email` for this sign-in. False for any
 * provider this does not know how to ask, so a new one fails closed.
 */
export async function providerVerifiedEmail(
	provider: string | undefined,
	email: string,
	profile: Record<string, unknown> | undefined,
	accessToken: string | undefined,
	fetchImpl: Fetch = fetch
): Promise<boolean> {
	switch (provider) {
		case "google":
		case "sso": {
			if (!claimTrue(profile?.email_verified)) return false;
			const asserted = typeof profile?.email === "string" ? profile.email.trim().toLowerCase() : null;
			return asserted === email.trim().toLowerCase();
		}
		case "github":
			return githubEmailVerified(accessToken, email, fetchImpl);
		default:
			return false;
	}
}
