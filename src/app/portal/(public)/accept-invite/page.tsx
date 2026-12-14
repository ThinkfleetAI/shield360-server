import { RedeemForm } from "@/components/portal/auth-forms";

// SHIELD: customer portal — accept an emailed invitation, with a password or
// without one (sign-in links then) (portal host: /accept-invite?token=…).

export const dynamic = "force-dynamic";

export default async function PortalAcceptInvitePage(props: { searchParams: Promise<{ token?: string }> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	return <RedeemForm purpose="invite" token={typeof searchParams.token === "string" ? searchParams.token : null} />;
}
