import { redirect } from "next/navigation";
import PortalShell from "@/components/portal/shell";
import { currentPortalPrincipal } from "@/lib/portal/access";

// SHIELD: customer portal — pages that need a portal session. Without one the
// browser goes to the portal's own sign-in; the SaaS login is never involved.

export const dynamic = "force-dynamic";

export default async function PortalAppLayout({ children }: { children: React.ReactNode }) {
	const principal = await currentPortalPrincipal();
	if (!principal) redirect("/sign-in");
	return (
		<PortalShell user={{ email: principal.user.email, name: principal.user.name, role: principal.user.role, customerName: principal.customer.name }}>
			{children}
		</PortalShell>
	);
}
