"use client";

import { ShieldCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import SecuritySettings from "@/components/(playground)/organisation/security/security-settings";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: Organisation → Security. SAML single sign-on, enforced SSO, the
// group-to-role mapping and SCIM provisioning for the current organisation.
export default function OrganisationSecurityPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.ORGANISATION}
				title={m.SSO_PAGE_TITLE}
				description={m.SSO_PAGE_DESCRIPTION}
				icon={<ShieldCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<SecuritySettings />
			</section>
		</div>
	);
}
