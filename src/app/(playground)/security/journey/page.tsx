"use client";

import { Medal } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import SecurityJourney from "@/components/(playground)/security/journey/security-journey";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: security journey — Security → Overview → Journey: the maturity tier
// and the recommendations behind it, from the environment's real gaps. A tab
// of the Security home; the routes decide what the person may see and do.
export default function SecurityJourneyPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_SECURITY} title={m.SJ_TITLE} description={m.SJ_DESCRIPTION} icon={<Medal className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary p-3 lg:p-4">
				<FeatureAccess access="risk.read" requireProject>
					<SecurityJourney />
				</FeatureAccess>
			</section>
		</div>
	);
}
