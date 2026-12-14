import { redirect } from "next/navigation";
import { moduleAccessSnapshot } from "@/lib/modules/snapshot";
import { landingPath, withSearch } from "@/lib/workspaces/landing";

// SHIELD: landing — Home is gone: its "Security at a glance" section is the top
// of the Security command center, the main page now. Old links and bookmarks
// to /home land there (or on the person's own workspace home), query kept. On
// the customer portal host, /home is the portal overview: the middleware
// rewrites it to /portal before this page is reached.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	const [snapshot, search] = await Promise.all([moduleAccessSnapshot(), props.searchParams]);
	redirect(withSearch(landingPath(snapshot), search));
}
