import { redirect } from "next/navigation";
import { SETUP_TABS, setupRedirectTarget } from "@/lib/platform/connect/setup-links";

// SHIELD: setup guides moved into /setup; old links keep working.
export default async function SetupGuidesPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	redirect(setupRedirectTarget(searchParams, SETUP_TABS.guides));
}
