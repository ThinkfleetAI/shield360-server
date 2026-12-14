"use client";

import { ShieldCheck } from "lucide-react";
import AppsList from "@/components/(playground)/application-security/apps-list";
import { HEADER_TONE } from "@/components/(playground)/application-security/parts";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

// SHIELD: Application security — every app and how it is protected.
export default function ApplicationSecurityPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.APPSEC_EYEBROW} title={m.APPSEC_TITLE} description={m.APPSEC_PURPOSE} icon={<ShieldCheck className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
				<FeatureAccess access="compliance.dataprotection.view" requireProject>
					<AppsList />
				</FeatureAccess>
			</section>
		</div>
	);
}
