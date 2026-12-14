import { redirect } from "next/navigation";
import { RequestAccessForm } from "@/components/portal/request-access";
import { currentPortalPrincipal } from "@/lib/portal/access";

// SHIELD: customer portal — Request access (portal host: /request-access).

export const dynamic = "force-dynamic";

export default async function PortalRequestAccessPage() {
	if (await currentPortalPrincipal()) redirect("/home");
	return <RequestAccessForm />;
}
