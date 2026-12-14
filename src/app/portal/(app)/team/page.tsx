import { redirect } from "next/navigation";
import PortalTeam from "@/components/portal/team";
import { currentPortalPrincipal } from "@/lib/portal/access";

// SHIELD: customer portal — Team (portal host: /team). Owners manage people;
// members see the list. The API enforces it.

export const dynamic = "force-dynamic";

export default async function PortalTeamPage() {
	const principal = await currentPortalPrincipal();
	if (!principal) redirect("/sign-in");
	return <PortalTeam owner={principal.user.role === "owner"} selfId={principal.user.id} />;
}
