import { redirect } from "next/navigation";
import { SETUP_TABS, setupRedirectTarget } from "@/lib/platform/connect/setup-links";

// SHIELD: Connect an app moved into /setup; old links keep working.
export default async function ConnectPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	redirect(setupRedirectTarget(searchParams, SETUP_TABS.connect));
}
