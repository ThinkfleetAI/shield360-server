"use client";

import { Suspense } from "react";
import { Presentation } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import ManagementReviews from "@/components/(playground)/compliance/management-reviews";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Compliance → Management review (ISO/IEC 42001 clause 9.3) — reviews,
// their generated input pack, decisions and actions. ?review=<id> opens one.
export default function ManagementReviewPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CONTROLS_PAGE_EYEBROW}
				title={m.REVIEWS_PAGE_TITLE}
				description={m.REVIEWS_PAGE_DESCRIPTION}
				icon={<Presentation className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<ManagementReviews />
				</Suspense>
			</section>
		</div>
	);
}
