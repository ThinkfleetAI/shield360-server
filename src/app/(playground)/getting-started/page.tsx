import { redirect } from "next/navigation";
import { setupRedirectTarget } from "@/lib/platform/connect/setup-links";

// SHIELD: Getting started moved into /setup; old links keep working.
export default async function GettingStartedPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	redirect(setupRedirectTarget(searchParams));
}
