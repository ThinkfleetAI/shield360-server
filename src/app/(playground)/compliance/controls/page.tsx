"use client";

import { Suspense } from "react";
import { ClipboardCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import Controls from "@/components/(playground)/compliance/controls";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Compliance → Controls — control status by framework.
export default function ControlsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CONTROLS_PAGE_EYEBROW}
				title={m.CONTROLS_PAGE_TITLE}
				description={m.CONTROLS_PAGE_DESCRIPTION}
				icon={<ClipboardCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<Controls />
				</Suspense>
			</section>
		</div>
	);
}
