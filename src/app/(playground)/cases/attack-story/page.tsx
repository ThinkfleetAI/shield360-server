import { redirect } from "next/navigation";
import { legacyInvestigationHref } from "@/lib/security/investigation/shared";

// SHIELD: investigation — this screen became part of Security → Investigate
// (Live + Investigation). Old links keep working: they open the Investigation
// screen with the same subject and window.
export default async function LegacyInvestigationRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(legacyInvestigationHref("attack-story", await searchParams));
}
