import { redirect } from "next/navigation";
import { legacyProtectionEventsRedirect } from "@/lib/security/protection-events";

// SHIELD: security consolidation — Security → WAF → Events is the "waf" layer of
// Security → App protection → Events now; old links keep working, with their query.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(legacyProtectionEventsRedirect("waf", await props.searchParams));
}
