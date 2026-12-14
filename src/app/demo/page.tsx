import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/auth";
import { DEFAULT_LOGGED_IN_ROUTE } from "@/constants/route";
import { demoEnabled, isDemoUserId } from "@/lib/demo/config";
import { demoGateUrl, demoGated } from "@/lib/demo/leads";
import DemoEntry from "./demo-entry";

// SHIELD: demo — "Try the demo". Signs the visitor in as the shared read-only
// demo user (the "demo" provider in app/auth.ts, which takes no input) and
// sends them to the app. A 404 unless this is the cloud edition with a demo
// organisation and user configured.

export const dynamic = "force-dynamic";

export default async function DemoPage(props: { searchParams: Promise<{ pass?: string | string[] }> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	if (!demoEnabled()) notFound();
	// SHIELD: gated demo — the pass from the visitor's demo link, if any.
	const pass = typeof searchParams?.pass === "string" ? searchParams.pass : null;
	const gated = demoGated();

	const session = (await getServerSession(authOptions).catch(() => null)) as { user?: { id?: string } } | null;
	const userId = session?.user?.id;
	if (userId && isDemoUserId(userId)) redirect(DEFAULT_LOGGED_IN_ROUTE);

	// SHIELD: gated demo — without a pass there is nothing to sign in with: the form is where one comes from.
	if (gated && !pass) redirect(demoGateUrl());

	return <DemoEntry signedInElsewhere={Boolean(userId)} pass={pass} gateUrl={gated ? demoGateUrl() : null} />;
}
