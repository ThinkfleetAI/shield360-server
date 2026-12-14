"use client";

import { Gauge } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Risk from "@/components/(playground)/security/automation/risk";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: security automation — Security → Respond. The routes authorize; this only shows and edits.
export default function RiskPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.WORKSPACE_SECTION_RESPOND} title={m.ENTITY_RISK_PAGE_TITLE} description={m.ENTITY_RISK_PAGE_DESCRIPTION} icon={<Gauge className="h-4 w-4" />} tone={HEADER_TONE} />
			<FeatureAccess access="policies.read" requireProject>
				<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
					<Risk />
				</section>
			</FeatureAccess>
		</div>
	);
}
