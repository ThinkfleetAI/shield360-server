"use client";

import { Suspense } from "react";
import { Scale } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import ImpactAssessments from "@/components/(playground)/compliance/impact-assessments";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Govern → Impact assessments — AI system impact assessments
// (ISO/IEC 42001 A.5.2–A.5.5), pre-filled from what was observed.
// ?assessment=<id> (the link alerts carry) opens that version; ?asset=<key>
// opens the asset's latest.
export default function ImpactAssessmentsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CONTROLS_PAGE_EYEBROW}
				title={m.IMPACT_PAGE_TITLE}
				description={m.IMPACT_PAGE_DESCRIPTION}
				icon={<Scale className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<ImpactAssessments />
				</Suspense>
			</section>
		</div>
	);
}
