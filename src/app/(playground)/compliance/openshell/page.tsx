import { redirect } from "next/navigation";
import { foldedRulesRedirect } from "@/lib/security/rules/legacy-pages";

// SHIELD: security consolidation — Policies → OpenShell sandboxes is the "OpenShell" tab of Security → Rules now;
// old links, alerts and bookmarks keep working, with their query.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(foldedRulesRedirect("openshell", await props.searchParams));
}
