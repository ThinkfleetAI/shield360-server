"use client";

import { Suspense } from "react";
import { Landmark } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import EuAiAct from "@/components/(playground)/compliance/eu-ai-act";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Compliance → EU AI Act — every operator Article of Regulation (EU)
// 2024/1689 with its status, the organisation's roles, AI system
// classification, serious incidents and AI literacy. ?tab= opens one view.
export default function EuAiActPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CONTROLS_PAGE_EYEBROW}
				title={m.EU_PAGE_TITLE}
				description={m.EU_PAGE_DESCRIPTION}
				icon={<Landmark className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<EuAiAct />
				</Suspense>
			</section>
		</div>
	);
}
