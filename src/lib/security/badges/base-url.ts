// SHIELD: "Secured by Shield360" badge — the base URL public links are built
// on: the deployment's own address (NEXTAUTH_URL, as lib/mail/invitations.ts
// appUrl reads it), without a trailing slash. Kept apart so the settings
// store does not pull in the mail stack.

export function publicBaseUrl(env: Record<string, string | undefined> = process.env): string {
	return (env.NEXTAUTH_URL || "").replace(/\/+$/, "");
}
