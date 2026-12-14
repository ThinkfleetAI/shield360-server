"use client";

import { Suspense } from "react";
import { Gavel } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import RaspDecisionQueue from "@/components/(playground)/compliance/rasp-decision-queue";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300";

// SHIELD: Detections → RASP decisions: monitor-mode runtime protection reports a person decides.
export default function RaspDecisionsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.RASP_QUEUE_PAGE_EYEBROW}
				title={m.RASP_QUEUE_PAGE_TITLE}
				description={m.RASP_QUEUE_PAGE_DESCRIPTION}
				icon={<Gavel className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex items-center justify-end gap-3 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
					<Filter />
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					<FeatureAccess access="compliance.dataprotection.view" requireProject>
						<Suspense fallback={null}>
							<RaspDecisionQueue />
						</Suspense>
					</FeatureAccess>
				</div>
			</section>
		</div>
	);
}
