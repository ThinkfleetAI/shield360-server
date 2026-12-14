import { notFound } from "next/navigation";
import { FileKey2 } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import LicenseIssuer from "@/components/(playground)/settings/super-admin/license-issuer";
import getMessage from "@/constants/messages";
import { canIssueLicenses } from "@/lib/licensing/issuer-access";

// SHIELD: licensing — Settings → Super admin → Customer licences. Exists only
// in the cloud edition, for a platform administrator (SHIELD360_PLATFORM_ADMIN_USER_IDS);
// everyone else gets a 404. The API routes check the same thing themselves.

export const dynamic = "force-dynamic";

const HEADER_TONE =
	"border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/40 dark:text-violet-300";

export default async function CustomerLicensesPage() {
	if (!(await canIssueLicenses())) notFound();
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.LICENSE_ISSUER_EYEBROW}
				title={m.LICENSE_ISSUER_TITLE}
				description={m.LICENSE_ISSUER_DESCRIPTION}
				icon={<FileKey2 className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<LicenseIssuer />
			</section>
		</div>
	);
}
