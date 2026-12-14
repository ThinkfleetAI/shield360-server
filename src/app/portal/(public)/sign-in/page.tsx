import { redirect } from "next/navigation";
import { SignInForm } from "@/components/portal/auth-forms";
import { currentPortalPrincipal } from "@/lib/portal/access";
import { PORTAL_SSO_ERRORS, type PortalSsoErrorCode } from "@/lib/portal/sso/types";

// SHIELD: customer portal — Sign in (portal host: /sign-in). An SSO sign-in
// that was refused comes back here with ?sso_error=<code>; only known codes
// are shown (as fixed messages), never text from the query string.

export const dynamic = "force-dynamic";

export default async function PortalSignInPage(props: { searchParams: Promise<{ sso_error?: string | string[] }> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	if (await currentPortalPrincipal()) redirect("/home");
	const raw = typeof searchParams?.sso_error === "string" ? searchParams.sso_error : null;
	const ssoError = raw && (PORTAL_SSO_ERRORS as readonly string[]).includes(raw) ? (raw as PortalSsoErrorCode) : null;
	return <SignInForm ssoError={ssoError} />;
}
