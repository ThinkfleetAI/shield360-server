"use client";

import { Suspense } from "react";
import { Sparkles } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import FindingsInbox from "@/components/(playground)/analyst/findings-inbox";
import { Loading } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import SourceViewBack from "@/components/(playground)/detections/source-view-back";

const HEADER_TONE =
	"border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/40 dark:text-violet-300";

// SHIELD: Monitor → Findings — what the AI analyst found. ?finding=<id> opens one.
export default function AnalystFindingsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.ANALYST_EYEBROW}
				title={m.ANALYST_FINDINGS_TITLE}
				description={m.ANALYST_FINDINGS_DESCRIPTION}
				icon={<Sparkles className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			{/* SHIELD: security consolidation — a source's own view of the one Detections list. */}
			<SourceViewBack sources={["analyst"]} />
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<Loading />}>
					<FindingsInbox />
				</Suspense>
			</section>
		</div>
	);
}
