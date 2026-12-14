import { redirect } from "next/navigation";
import { legacyRulesPageRedirect } from "@/lib/security/rules/legacy-pages";

// SHIELD: one rules engine — WAF → Rules & setup is the Edge WAF section of
// Security → Rules → Protection settings now (setup steps, per-route WAF mode,
// AI app checks and the firewall settings, the defaults rules override). Old
// links and bookmarks keep working, with their query.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(legacyRulesPageRedirect("waf", await props.searchParams));
}
