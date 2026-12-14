import { redirect } from "next/navigation";
import { threatIntelRedirect } from "@/lib/security/rules/legacy-pages";

// SHIELD: threat intel in Rules — Threat intel is a tab of Security → Rules now, so everything that blocks is on one
// screen; old links, alerts and bookmarks keep working, with their query.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(threatIntelRedirect(await props.searchParams));
}
