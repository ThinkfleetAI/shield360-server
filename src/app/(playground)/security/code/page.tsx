import { redirect } from "next/navigation";
import { legacyVulnerabilitiesRedirect } from "@/lib/security/vulnerabilities/links";

// SHIELD: security consolidation — Code security is the Code tab of Security → Vulnerabilities now;
// old links, alerts and bookmarks keep working, with their query.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(legacyVulnerabilitiesRedirect("code", await props.searchParams));
}
