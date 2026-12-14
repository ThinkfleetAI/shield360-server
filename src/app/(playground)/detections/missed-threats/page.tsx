"use client";

import { EyeOff } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import MissedThreats from "@/components/(playground)/security/missed-threats/missed-threats";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import SourceViewBack from "@/components/(playground)/detections/source-view-back";

const HEADER_TONE = "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300";

// SHIELD: AI Defense — what people miss: Security → Detections → Missed threats. The routes authorize; this only shows and edits.
export default function MissedThreatsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_HUB_DETECTIONS} title={m.MT_PAGE_TITLE} description={m.MT_PAGE_DESCRIPTION} icon={<EyeOff className="h-4 w-4" />} tone={HEADER_TONE} />
			{/* SHIELD: security consolidation — a source's own view of the one Detections list. */}
			<SourceViewBack sources={["missed_threat"]} />
			<FeatureAccess access="collector.read" requireProject>
				<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
					<MissedThreats />
				</section>
			</FeatureAccess>
		</div>
	);
}
