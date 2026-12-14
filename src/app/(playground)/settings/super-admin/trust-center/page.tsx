import { notFound } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import TrustCenterAdmin from "@/components/(playground)/settings/super-admin/trust-center-admin";
import getMessage from "@/constants/messages";
import { canIssueLicenses } from "@/lib/licensing/issuer-access";

// SHIELD: trust center — Settings → Super admin → Trust center. Cloud
// edition, platform administrators only; everyone else gets a 404. The
// routes behind it check the same thing themselves.

export const dynamic = "force-dynamic";

const HEADER_TONE =
	"border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/40 dark:text-violet-300";

export default async function TrustCenterAdminPage() {
	if (!(await canIssueLicenses())) notFound();
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.LICENSE_ISSUER_EYEBROW}
				title={m.TRUST_ADMIN_TITLE}
				description={m.TRUST_ADMIN_DESCRIPTION}
				icon={<ShieldCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<TrustCenterAdmin />
			</section>
		</div>
	);
}
