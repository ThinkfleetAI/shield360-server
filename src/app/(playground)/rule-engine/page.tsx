import { redirect } from "next/navigation";
import { foldedRulesRedirect } from "@/lib/security/rules/legacy-pages";

// SHIELD: security consolidation — Policies → Detection rules is the "Detection rules" tab of Security → Rules now;
// old links, alerts and bookmarks keep working, with their query.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(foldedRulesRedirect("detection", await props.searchParams));
}
