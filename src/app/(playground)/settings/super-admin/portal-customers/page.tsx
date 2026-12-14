import { notFound } from "next/navigation";
import { Building2 } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import PortalCustomers from "@/components/(playground)/settings/super-admin/portal-customers";
import getMessage from "@/constants/messages";
import { canIssueLicenses } from "@/lib/licensing/issuer-access";

// SHIELD: customer portal — Settings → Super admin → Portal customers. Cloud
// edition, platform administrators only; everyone else gets a 404. The API
// routes check the same thing themselves.

export const dynamic = "force-dynamic";

const HEADER_TONE =
	"border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/40 dark:text-violet-300";

export default async function PortalCustomersPage() {
	if (!(await canIssueLicenses())) notFound();
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.LICENSE_ISSUER_EYEBROW}
				title={m.PORTAL_ADMIN_CUSTOMERS_TITLE}
				description={m.PORTAL_ADMIN_CUSTOMERS_DESCRIPTION}
				icon={<Building2 className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<PortalCustomers />
			</section>
		</div>
	);
}
