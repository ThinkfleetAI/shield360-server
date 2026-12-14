import { RedeemForm } from "@/components/portal/auth-forms";

// SHIELD: customer portal — set a new password from an emailed reset link
// (portal host: /reset-password?token=…).

export const dynamic = "force-dynamic";

export default async function PortalResetPasswordPage(props: { searchParams: Promise<{ token?: string }> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	return <RedeemForm purpose="password_reset" token={typeof searchParams.token === "string" ? searchParams.token : null} />;
}
