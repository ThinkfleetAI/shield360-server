import { redirect } from "next/navigation";
import { legacyVulnerabilitiesRedirect } from "@/lib/security/vulnerabilities/links";

// SHIELD: security consolidation — Known CVEs is the Dependencies tab (OS packages are the tab beside it) of Security → Vulnerabilities now;
// old links, alerts and bookmarks keep working, with their query.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(legacyVulnerabilitiesRedirect("known-cves", await props.searchParams));
}
