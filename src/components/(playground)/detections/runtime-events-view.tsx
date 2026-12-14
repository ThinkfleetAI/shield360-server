"use client";

import { Suspense } from "react";
import { Flame } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import RuntimeEvents from "@/components/(playground)/detections/runtime-events";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import SourceViewBack from "@/components/(playground)/detections/source-view-back";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: runtime events — Security → Detections → Runtime events: WAF (Shield360 Edge) and Tetragon.
export default function RuntimeEventsView() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_MONITOR} title={m.RUNTIME_EVENTS_TITLE} description={m.RUNTIME_EVENTS_PURPOSE} icon={<Flame className="h-4 w-4" />} tone={HEADER_TONE} />
			{/* SHIELD: security consolidation — a source's own view of the one Detections list. */}
			<SourceViewBack sources={["waf", "tetragon"]} />
			<FeatureAccess access="compliance.dataprotection.view" requireProject>
				<Suspense fallback={null}>
					<RuntimeEvents />
				</Suspense>
			</FeatureAccess>
		</div>
	);
}
