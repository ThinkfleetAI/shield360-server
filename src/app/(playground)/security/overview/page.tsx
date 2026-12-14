"use client";

import { BarChart3 } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import SecurityOverview from "@/components/(playground)/security/overview/security-overview";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: security overview charts — Security → Overview → Charts: the last
// hour as charts that drill down. A tab of the Security home; the route
// decides what the person may see.
export default function SecurityOverviewChartsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_SECURITY} title={m.SOV_TITLE} description={m.SOV_DESCRIPTION} icon={<BarChart3 className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary p-3 lg:p-4">
				<FeatureAccess access="compliance.dataprotection.view" requireProject>
					<SecurityOverview />
				</FeatureAccess>
			</section>
		</div>
	);
}
