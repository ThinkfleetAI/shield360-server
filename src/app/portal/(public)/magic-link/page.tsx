import { RedeemForm } from "@/components/portal/auth-forms";

// SHIELD: customer portal — the page an emailed sign-in link opens (portal
// host: /magic-link?token=…). The token is spent only when the person clicks.

export const dynamic = "force-dynamic";

export default async function PortalMagicLinkPage(props: { searchParams: Promise<{ token?: string }> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	return <RedeemForm purpose="magic_link" token={typeof searchParams.token === "string" ? searchParams.token : null} />;
}
